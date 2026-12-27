import { type DatabaseTransaction, type Day, deleteRow, updateRow } from '@clinova/database';
import type { Insertable } from 'kysely';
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
