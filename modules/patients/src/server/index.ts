import type { DatabaseTransaction } from '@clinova/database';
import { sql } from 'kysely';

export { type MergeReport, mergeSamePerson } from './merge.ts';
export type { PatientsTables } from './tables.ts';

/** 同一個人合併在一起的每一份病歷，包括自己；用哪一份來查都一樣。 */
export async function samePersonIds(trx: DatabaseTransaction, patientId: string): Promise<string[]> {
  return (await sql<{ id: string }>`select id from patients.same_person_ids(${patientId}) as id`.execute(trx)).rows.map(({ id }) => id);
}

/** 轉入可以寫的表，和從就診抄過來的欄位（docs/tasks/import-rows.md）。 */
export const IMPORT_TABLES = { 'patients.patient': [], 'patients.patient_number': [], 'patients.contact': [], 'patients.allergy': [], 'patients.special_status': [] } as const;
export const PATIENT = 'patients.patient';
/** 合併時由程式寫的，不是人改的。 */
export const MERGE_COLUMNS = ['merged_into', 'merged_at'];
