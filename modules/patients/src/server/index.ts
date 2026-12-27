import type { DatabaseTransaction } from '@clinova/database';
import { sql } from 'kysely';

export { isClear, type MergeReport, mergeSamePerson } from './merge.ts';
export type { PatientsTables } from './tables.ts';

/** 同一個人合併在一起的每一份病歷，包括自己；用哪一份來查都一樣。 */
export async function samePersonIds(trx: DatabaseTransaction, patientId: string): Promise<string[]> {
  return (await sql<{ id: string }>`select id from patients.same_person_ids(${patientId}) as id`.execute(trx)).rows.map(({ id }) => id);
}

/** 轉入可以寫的表，和從就診抄過來的欄位（docs/tasks/import-rows.md）。 */
export const IMPORT_TABLES = { 'patients.patient': [], 'patients.patient_number': [], 'patients.contact': [], 'patients.allergy': [], 'patients.special_status': [] } as const;
export const PATIENT = 'patients.patient';
export const PATIENT_NUMBER = 'patients.patient_number';
/** 跟著人走的號碼；病歷號、其他的不算。 */
export const PERSONAL_NUMBERS = ['national_id', 'resident_id', 'passport'];

/** 有這個病歷號的病人。 */
export async function chartHolders(trx: DatabaseTransaction, value: string): Promise<string[]> {
  return (await sql<{ patient_id: string }>`select patient_id from patients.patient_number where kind = 'chart' and value = ${value}`.execute(trx)).rows.map(({ patient_id }) => patient_id);
}
/** 合併時由程式寫的，不是人改的。 */
export const MERGE_COLUMNS = ['merged_into', 'merged_at'];
