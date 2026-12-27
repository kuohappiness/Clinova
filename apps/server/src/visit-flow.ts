// 掛號與就診要一起存的流程（docs/plans/data-model.md〈全部的表都照這樣做〉第 5 點）：依序叫各個模組，全部成功或全部退回。
// 都在 saveAs 給的交易裡跑：同一次要一起存的（轉入的對照、醫師寫的病歷）放在同一個 saveAs。
import { deleteChargesOn, leaveVisit, nhiPointsOn } from '@clinova/billing/server';
import type { DatabaseTransaction } from '@clinova/database';
import { checkLinks, deleteItem, deleteVisitOrders, type OtherVisit, otherVisits, recordsOf } from '@clinova/orders/server';
import { samePersonIds } from '@clinova/patients/server';
import { addRegistration, correct, type Correction, deleteRegistration, DONE, lockRegistration, type NewRegistration, setStatus } from '@clinova/registration/server';
import { addEmptyVisit, type ClaimedVisit, claimVisit, deleteVisitRow, registrationIdOf, setCompleted, visitIdOf } from '@clinova/visits/server';

/** 讀到的那一筆：編號與版本。 */
interface Read {
  id: string;
  version: number;
}

/** 掛號，同時建立空的就診；回傳掛號的編號。轉入的也走這裡，之後讀到來源的就診再更新那一筆。 */
export async function register(trx: DatabaseTransaction, registration: NewRegistration): Promise<string> {
  // 轉入的可以一開始就是完診：完診時間等讀到來源的就診才知道。
  if (registration.status === DONE && !registration.imported) throw new TypeError('新掛號不能一開始就是完診');
  const { id, ...same } = await addRegistration(trx, registration);
  await addEmptyVisit(trx, { registration_id: id, ...same });
  return id;
}

/** 改病人狀態，同時記下或清掉完診時間；回傳掛號的新版本。 */
export async function changeStatus(trx: DatabaseTransaction, registration: { id: string; version: number }, status: string): Promise<number> {
  const { version, previous } = await setStatus(trx, registration, status);
  // 本來就是完診的再存一次，不動時間：轉入的舊就診可能不知道幾點完診，不能補成今天。
  if ((previous === DONE) !== (status === DONE)) await setCompleted(trx, registration.id, status === DONE);
  return version;
}

/** 就診底下的內容彼此對不起來，整次存檔都不算。 */
export class VisitProblemsError extends Error {
  override name = 'VisitProblemsError';
  statusCode = 422;
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`沒有存檔：${problems.join('；')}`);
    this.problems = problems;
  }
}

/** 療程或處方已經在別次就診做過、領過，要先處理那幾次。 */
export class OtherVisitsError extends Error {
  override name = 'OtherVisitsError';
  statusCode = 409;
  readonly visits: OtherVisit[];
  constructor(visits: OtherVisit[]) {
    super(`療程或處方連到別次就診，要先處理這幾次：${visits.map(({ visit_date, is_deleted }) => visit_date + (is_deleted ? '（就診已刪除，發過藥）' : '')).join('、')}`);
    this.visits = visits;
  }
}

/** 占住就診。先鎖掛號：改狀態與更正也是先掛號、後就診，順序一樣才不會互相卡住。 */
async function claim(trx: DatabaseTransaction, visit: Read): Promise<ClaimedVisit> {
  const registration = await registrationIdOf(trx, visit.id);
  if (registration !== undefined) await lockRegistration(trx, registration);
  return claimVisit(trx, visit);
}

/** 改就診底下的任何東西（病歷、診斷、處方、處方箋、療程、執行、調劑、費用）都包在這裡，同一次存檔的放在同一個 work。
 *  先占住那一筆就診：有人先存過就丟 ChangedError，整個退回；存完再檢查資料庫擋不到的規矩。
 *  收付款不經過這裡，只看自己的版本：櫃台收錢才不會讓醫師存不了檔。
 *  work 裡要再改就診那一筆時，用給的 version。 */
export async function saveVisit<Result>(trx: DatabaseTransaction, visit: Read, work: (visit: ClaimedVisit) => Promise<Result>): Promise<Result> {
  const { claimed, check } = await openVisit(trx, visit);
  const result = await work(claimed);
  await check();
  return result;
}

/** saveVisit 拆成前後兩半，給轉入用：重跑時多半沒有要改的，真的要改才占住。占住了，存完一定要 check。
 *  isNew：同一個交易裡剛建立的，底下還沒有東西。 */
export async function openVisit(trx: DatabaseTransaction, visit: Read, isNew = false): Promise<{ claimed: ClaimedVisit; check: () => Promise<void> }> {
  const claimed = await claim(trx, visit);
  // 舊資料或拆開合併之後，本來就可能有對不起來的：只擋這次存檔新弄出來的，不然那次就診再也改不了。
  const before = new Set(isNew ? [] : await visitProblems(trx, claimed));
  const check = async () => {
    const problems = (await visitProblems(trx, claimed)).filter((problem) => !before.has(problem));
    if (problems.length) throw new VisitProblemsError(problems);
  };
  return { claimed, check };
}

async function visitProblems(trx: DatabaseTransaction, visit: ClaimedVisit): Promise<string[]> {
  const { problems, selfPaid } = await checkLinks(trx, visit.id, await samePersonIds(trx, visit.patient_id));
  return [...problems, ...await nhiPointsOn(trx, selfPaid)];
}

/** 更正掛錯的病人、日期、健保或純自費：改掛號那一筆，底下的由資料庫一路跟著改；回傳掛號的新版本。 */
export async function correctRegistration(trx: DatabaseTransaction, registration: Read, changes: Correction): Promise<number> {
  const { version, isOtherPatient } = await correct(trx, registration, changes);
  // 改完才看：別次就診正在存的，要等它存完才看得到。
  if (isOtherPatient) await stopIfLinked(trx, { visitId: await visitIdOf(trx, registration.id) }, 'both');
  return version;
}

/** 刪一項處方，連到它、它的執行、它的調劑的費用一起刪；發過的藥留著調劑紀錄。
 *  回傳就診的新版本：同一次存檔還要改別的，再拿它叫 saveVisit。不要放進 saveVisit 的 work 裡：
 *  留下的調劑清空了處方，會被當成新輸入卻沒寫處方的，整次退回。 */
export async function deleteOrderItem(trx: DatabaseTransaction, visit: Read, item: Read): Promise<number> {
  const { id: visitId, version } = await claim(trx, visit);
  await stopIfLinked(trx, { visitId, orderItemId: item.id });
  await deleteChargesOn(trx, await recordsOf(trx, item.id));
  await deleteItem(trx, visitId, item);
  return version;
}

/** 刪掉一次掛號、它的就診和底下的全部；收過的錢與發過的藥留著，查得到是誰的。 */
export async function deleteVisit(trx: DatabaseTransaction, registration: Read, visit: Read): Promise<void> {
  const claimed = await claim(trx, visit);
  await stopIfLinked(trx, { visitId: claimed.id });
  // 照模組的先後，從後面的刪起。
  await leaveVisit(trx, claimed.id);
  await deleteVisitOrders(trx, claimed.id);
  await deleteVisitRow(trx, claimed);
  await deleteRegistration(trx, registration);
}

async function stopIfLinked(trx: DatabaseTransaction, ...what: [part: Parameters<typeof otherVisits>[1], direction?: 'both']): Promise<void> {
  const visits = await otherVisits(trx, ...what);
  if (visits.length) throw new OtherVisitsError(visits);
}
