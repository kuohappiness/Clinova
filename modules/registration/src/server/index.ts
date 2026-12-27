import { type DatabaseTransaction, updateRow } from '@clinova/database';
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

/** 只改掛號的狀態；完診時間要一起改，所以由主程式的 changeStatus 叫用。回傳新的版本。 */
export function setStatus(trx: DatabaseTransaction, registration: { id: string; version: number }, status: string): Promise<number> {
  return updateRow(trx.withTables<RegistrationTables>(), 'registration.registration', registration, { status });
}
