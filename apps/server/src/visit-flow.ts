// 掛號與就診要一起存的流程（docs/plans/data-model.md〈全部的表都照這樣做〉第 5 點）：依序叫各個模組，全部成功或全部退回。
import { type Actor, type Database, saveAs } from '@clinova/database';
import { addRegistration, DONE, type NewRegistration, setStatus } from '@clinova/registration/server';
import { addEmptyVisit, setCompleted } from '@clinova/visits/server';

/** 掛號，同時建立空的就診；回傳掛號的編號。轉入的也走這裡，之後讀到來源的就診再更新那一筆。 */
export function register(db: Database, actor: Actor, registration: NewRegistration): Promise<string> {
  // 轉入的可以一開始就是完診：完診時間等讀到來源的就診才知道。
  if (registration.status === DONE && !registration.imported) throw new TypeError('新掛號不能一開始就是完診');
  return saveAs(db, actor, async (trx) => {
    const { id, ...same } = await addRegistration(trx, registration);
    await addEmptyVisit(trx, { registration_id: id, ...same });
    return id;
  });
}

/** 改病人狀態，同時記下或清掉完診時間；回傳掛號的新版本。 */
export function changeStatus(db: Database, actor: Actor, registration: { id: string; version: number }, status: string): Promise<number> {
  return saveAs(db, actor, async (trx) => {
    const version = await setStatus(trx, registration, status);
    await setCompleted(trx, registration.id, status === DONE);
    return version;
  });
}
