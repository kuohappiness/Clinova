import { type DatabaseTransaction, updateRow } from '@clinova/database';
import { type Insertable, sql } from 'kysely';
import type { VisitsTables } from './tables.ts';

export type { VisitsTables };

/** 掛號時就要有的空白就診：醫師等開始看才填。imported 要和掛號一樣，之後轉入的內容有缺才放得進來。 */
export async function addEmptyVisit(
  trx: DatabaseTransaction, visit: Pick<Insertable<VisitsTables['visits.visit']>, 'registration_id' | 'patient_id' | 'payer' | 'visit_date' | 'imported'>,
): Promise<void> {
  await trx.withTables<VisitsTables>().insertInto('visits.visit').values(visit).execute();
}

/** 跟著掛號的狀態記下或清掉完診時間；已經對的就不動。沒有醫師的就診不能完診，資料庫會擋。 */
export async function setCompleted(trx: DatabaseTransaction, registrationId: string, isCompleted: boolean): Promise<void> {
  const visits = trx.withTables<VisitsTables>();
  // 只動完診時間，不會蓋掉別人改的內容，所以用當下的版本。
  const visit = await visits.selectFrom('visits.visit').select(['id', 'version', 'completed_at']).where('registration_id', '=', registrationId).forUpdate().executeTakeFirstOrThrow();
  if ((visit.completed_at !== null) === isCompleted) return;
  await updateRow(visits, 'visits.visit', visit, { completed_at: isCompleted ? sql<Date>`now()` : null });
}
