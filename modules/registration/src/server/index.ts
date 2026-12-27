import { type DatabaseTransaction, type Day, deleteRow, updateRow } from '@clinova/database';
import { type Insertable, sql, type UpdateObject } from 'kysely';
import type { RegistrationTables } from './tables.ts';

export type { RegistrationTables };
export type NewRegistration = Insertable<RegistrationTables['registration.registration']>;

/** 完診的狀態；是不是完診以掛號的狀態為準。 */
export const DONE = 'done';

export function addRegistration(trx: DatabaseTransaction, registration: NewRegistration) {
  return trx.withTables<RegistrationTables>().insertInto('registration.registration').values(registration)
    .returning(['id', 'patient_id', 'payer', 'visit_date', 'imported']).executeTakeFirstOrThrow();
}

/** 只改掛號的狀態，回傳新的版本與原本的狀態；完診時間要一起改，所以由主程式的 changeStatus 叫用。 */
export async function setStatus(trx: DatabaseTransaction, registration: { id: string; version: number }, status: string): Promise<{ version: number; previous: string | undefined }> {
  const registrations = trx.withTables<RegistrationTables>();
  // 讀了之後到更新之前有人改過的話，下面的版本就不對，不會拿錯的狀態往下做。
  const before = await registrations.selectFrom('registration.registration').select('status').where('id', '=', registration.id).executeTakeFirst();
  return { version: await updateRow(registrations, 'registration.registration', registration, { status }), previous: before?.status };
}

/** 先鎖住掛號，不改內容。要動就診的流程都先鎖掛號、再動就診，兩邊同時存才不會互相卡住。 */
export async function lockRegistration(trx: DatabaseTransaction, id: string): Promise<void> {
  await trx.withTables<RegistrationTables>().selectFrom('registration.registration').select('id').where('id', '=', id).forUpdate().execute();
}

/** 更正掛錯的病人、日期、健保或純自費；沒寫的不改。 */
export interface Correction {
  patient_id?: string;
  payer?: 'nhi' | 'self';
  visit_date?: Day;
}

/** 只改掛號，就診和它底下的由資料庫跟著改；連到別次就診的要另外擋，所以由主程式的 correctRegistration 叫用。 */
export async function correct(trx: DatabaseTransaction, registration: { id: string; version: number }, { patient_id, payer, visit_date }: Correction): Promise<{ version: number; isOtherPatient: boolean }> {
  const registrations = trx.withTables<RegistrationTables>();
  const before = await registrations.selectFrom('registration.registration').select('patient_id').where('id', '=', registration.id).executeTakeFirst();
  const version = await updateRow(registrations, 'registration.registration', registration, { patient_id, payer, visit_date });
  return { version, isOtherPatient: patient_id !== undefined && patient_id !== before?.patient_id };
}

/** 刪掉掛號；就診要先刪，資料庫會擋。 */
export function deleteRegistration(trx: DatabaseTransaction, registration: { id: string; version: number }): Promise<void> {
  return deleteRow(trx.withTables<RegistrationTables>(), 'registration.registration', registration);
}

/** 轉入可以寫的表，和從就診抄過來的欄位（docs/tasks/import-rows.md）。 */
export const IMPORT_TABLES = { 'registration.registration': [] } as const;
export const REGISTRATION = 'registration.registration';

/** 轉入時改狀態以外的內容與狀態：不記完診時間，因為來源可能沒有記幾點完診，不能補成現在。 */
export async function importRegistration(trx: DatabaseTransaction, registration: { id: string; version: number }, changes: Omit<UpdateObject<RegistrationTables, 'registration.registration'>, 'patient_id' | 'payer' | 'visit_date'>): Promise<number> {
  return updateRow(trx.withTables<RegistrationTables>(), 'registration.registration', registration, changes);
}

/** 這幾份病歷同一天、同樣是健保或純自費的掛號。合併過的要把同一個人的每一份都給進來。 */
export async function registrationsOn(trx: DatabaseTransaction, { patient_ids, payer, visit_date }: { patient_ids: string[]; payer: 'nhi' | 'self'; visit_date: Day }): Promise<string[]> {
  return (await trx.withTables<RegistrationTables>().selectFrom('registration.registration').select('id').where('patient_id', 'in', patient_ids).where('visit_date', '=', visit_date).where('payer', '=', payer).execute()).map(({ id }) => id);
}

/** 每份病歷最近一次看診的日期；沒來過的就沒有。 */
export async function lastVisitDates(trx: DatabaseTransaction, patientIds: string[]): Promise<Map<string, string>> {
  if (!patientIds.length) return new Map();
  const rows = await trx.withTables<RegistrationTables>().selectFrom('registration.registration').where('patient_id', 'in', patientIds).groupBy('patient_id').select(['patient_id', sql<string>`max(visit_date)::date`.as('last')]).execute();
  return new Map(rows.map(({ patient_id, last }) => [patient_id, last]));
}
