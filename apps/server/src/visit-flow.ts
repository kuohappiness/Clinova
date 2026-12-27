// 掛號與就診要一起存的流程（docs/plans/data-model.md〈全部的表都照這樣做〉第 5 點）：依序叫各個模組，全部成功或全部退回。
// 都在 saveAs 給的交易裡跑：同一次要一起存的（轉入的對照、醫師寫的病歷）放在同一個 saveAs。
import type { DatabaseTransaction } from '@clinova/database';
import { addRegistration, DONE, type NewRegistration, setStatus } from '@clinova/registration/server';
import { addEmptyVisit, setCompleted } from '@clinova/visits/server';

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
