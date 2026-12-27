import type { DatabaseTransaction } from '@clinova/database';
import { sql } from 'kysely';

export type { PatientsTables } from './tables.ts';

/** 同一個人合併在一起的每一份病歷，包括自己；用哪一份來查都一樣。 */
export async function samePersonIds(trx: DatabaseTransaction, patientId: string): Promise<string[]> {
  return (await sql<{ id: string }>`select id from patients.same_person_ids(${patientId}) as id`.execute(trx)).rows.map(({ id }) => id);
}
