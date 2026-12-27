import { type DatabaseTransaction, type Day, deleteRow, updateRow } from '@clinova/database';
import { type Insertable, sql } from 'kysely';
import type { VisitsTables } from './tables.ts';

export type { VisitsTables };

/** 就診上只有健保能填的欄位，純自費的一定空白（資料庫的 visit_nhi_only）。 */
export const INSURED_COLUMNS: readonly string[] = ['department_code', 'identity_code', 'copay_code', 'benefit_code'];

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

/** 這次存檔已經占住的就診：帶著讀到的版本更新過了，version 是新的。 */
export interface ClaimedVisit {
  id: string;
  version: number;
  patient_id: string;
  payer: 'nhi' | 'self';
  visit_date: Day;
}

/** 改就診底下的任何東西之前先占住那一筆就診：讀了之後有人先改過就丟 ChangedError，之後別人拿舊版本也存不了。 */
export async function claimVisit(trx: DatabaseTransaction, visit: { id: string; version: number }): Promise<ClaimedVisit> {
  const visits = trx.withTables<VisitsTables>();
  await updateRow(visits, 'visits.visit', visit, {});
  return visits.selectFrom('visits.visit').select(['id', 'version', 'patient_id', 'payer', 'visit_date']).where('id', '=', visit.id).executeTakeFirstOrThrow();
}

/** 先鎖住就診，不改內容，所以版本不變：正在看的人存檔時不會因此存不了。不在了是 undefined。 */
export function lockVisit(trx: DatabaseTransaction, registrationId: string): Promise<{ id: string; version: number; payer: 'nhi' | 'self' } | undefined> {
  return trx.withTables<VisitsTables>().selectFrom('visits.visit').select(['id', 'version', 'payer']).where('registration_id', '=', registrationId).forUpdate().executeTakeFirst();
}

export async function registrationIdOf(trx: DatabaseTransaction, visitId: string): Promise<string | undefined> {
  return (await trx.withTables<VisitsTables>().selectFrom('visits.visit').select('registration_id').where('id', '=', visitId).executeTakeFirst())?.registration_id;
}

/** 一次掛號只有一筆就診。 */
export async function visitIdOf(trx: DatabaseTransaction, registrationId: string): Promise<string> {
  return (await trx.withTables<VisitsTables>().selectFrom('visits.visit').select('id').where('registration_id', '=', registrationId).executeTakeFirstOrThrow()).id;
}

/** 刪掉就診，診斷跟著刪；處方、費用、收付款還連著的，資料庫會擋。 */
export function deleteVisitRow(trx: DatabaseTransaction, visit: { id: string; version: number }): Promise<void> {
  return deleteRow(trx.withTables<VisitsTables>(), 'visits.visit', visit);
}

/** 轉入可以寫的表，和從就診抄過來的欄位（docs/tasks/import-rows.md）。 */
export const IMPORT_TABLES = { 'visits.visit': [], 'visits.diagnosis': ['visit_id'] } as const;
export const VISIT = 'visits.visit';
/** 就診跟著掛號的欄位，要改就改掛號。 */
export const FROM_REGISTRATION = ['registration_id', 'patient_id', 'payer', 'visit_date'];
