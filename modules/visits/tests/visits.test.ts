import { fileURLToPath } from 'node:url';
import { asDay, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { type Insertable, type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { VisitsTables } from '../src/server/tables.ts';

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
let database: TestDatabase;
let db: Kysely<VisitsTables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<VisitsTables>();
  await saveAs(db, ACTOR, async (trx) => {
    await sql`insert into accounts.staff (name, role) values ('測試醫師', 'doctor')`.execute(trx);
    await sql`insert into patients.patient (name, birth_date, sex) values ('虛構甲', '1980-01-01', 'male'), ('虛構乙', '1980-01-01', 'male')`.execute(trx);
  });
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

type Visit = Insertable<VisitsTables['visits.visit']>;
const DAY = asDay('2026-12-27');
const register = async (payer: 'nhi' | 'self' = 'nhi') => (await saveAs(db, ACTOR, (trx) => sql<{ id: string }>`
  insert into registration.registration (patient_id, payer, visit_date, session, doctor_id, status, registered_at) values (1, ${payer}, ${DAY}, 'morning', 1, 'waiting', now()) returning id`.execute(trx))).rows[0]!.id;
const insert = (values: Visit) => saveAs(db, ACTOR, (trx) => trx.insertInto('visits.visit').values(values).returning('id').executeTakeFirstOrThrow());
const add = async (values: Partial<Visit> = {}) => insert({ registration_id: await register(values.payer), patient_id: '1', payer: 'nhi', visit_date: DAY, ...values });
const at = (time: string) => new Date(`2026-12-27T${time}:00+08:00`);

test('同一次掛號只有一筆就診；沒有這次掛號的擋下', async () => {
  const registration_id = await register();
  await add({ registration_id });
  await expect(add({ registration_id })).rejects.toMatchObject({ constraint: 'visit_registration_once' });
  await expect(add({ registration_id: '999' })).rejects.toMatchObject({ constraint: 'visit_same_as_registration' });
  await expect(add({ doctor_id: '999' })).rejects.toMatchObject({ constraint: 'visit_doctor_id_fkey' });
});

test('就診的病人、健保或純自費、日期和掛號不一樣：擋下', async () => {
  const registration_id = await register();
  for (const values of [{ patient_id: '2' }, { payer: 'self' as const }, { visit_date: asDay('2026-12-28') }]) {
    await expect(add({ registration_id, ...values })).rejects.toMatchObject({ constraint: 'visit_same_as_registration' });
  }
});

test('還沒開始看可以沒有醫師；開始或完診了就要有，轉入的可以空白但要標待確認', async () => {
  const required = { constraint: 'visit_doctor_id_required' };
  const review = { doctor_id: { raw: 'ZZ', reason: '找不到這位醫師' } };
  await add();
  for (const times of [{ started_at: at('09:00') }, { completed_at: at('09:00') }]) {
    await expect(add(times)).rejects.toMatchObject(required);
    await expect(add({ ...times, review })).rejects.toMatchObject(required);
    await expect(add({ ...times, imported: true })).rejects.toMatchObject(required);
    await add({ ...times, imported: true, review });
    await add({ ...times, doctor_id: '1' });
  }
});

test('完診早於開始：擋下；同一刻可以', async () => {
  await expect(add({ doctor_id: '1', started_at: at('09:01'), completed_at: at('09:00') })).rejects.toMatchObject({ constraint: 'visit_completed_after_started' });
  await add({ doctor_id: '1', started_at: at('09:00'), completed_at: at('09:00') });
});

test.each(['department_code', 'identity_code', 'copay_code', 'benefit_code'] as const)('純自費不能有 %s，健保可以', async (column) => {
  await add({ [column]: '01' });
  await expect(add({ payer: 'self', [column]: '01' })).rejects.toMatchObject({ constraint: 'visit_nhi_only' });
});

test('純自費可以寫轉診的院所', async () => {
  await add({ payer: 'self', referred_from: 'FAKE01', referred_to: 'FAKE02' });
});

test.each<[keyof Visit, string, (string | number)[], (string | number)[]]>([
  ['weight_kg', 'visit_weight_range', ['0.5', '700'], ['0', '700.1']],
  ['height_cm', 'visit_height_range', ['0.5', '300'], ['0', '300.1']],
  ['temperature_c', 'visit_temperature_range', ['20', '50'], ['19.9', '50.1']],
  ['systolic', 'visit_systolic_range', [1, 400], [0, 401]],
  ['diastolic', 'visit_diastolic_range', [1, 400], [0, 401]],
  ['pulse', 'visit_pulse_range', [1, 400], [0, 401]],
])('量測的範圍：%s', async (column, constraint, inside, outside) => {
  for (const value of inside) await add({ [column]: value });
  for (const value of outside) await expect(add({ [column]: value }), String(value)).rejects.toMatchObject({ constraint });
});

type Diagnosis = Insertable<VisitsTables['visits.diagnosis']>;
const diagnose = (values: Partial<Diagnosis> & { visit_id: string }) =>
  saveAs(db, ACTOR, (trx) => trx.insertInto('visits.diagnosis').values({ seq: 1, code_kind: 'icd10cm', code: 'L309', name: '虛構診斷', ...values }).execute());

test('診斷的順序：不能重複，可以一次對調；刪掉就診時一起刪', async () => {
  const [{ id: visit_id }, other] = [await add(), await add()];
  await diagnose({ visit_id });
  await diagnose({ visit_id, seq: 2, code: 'L200' });
  await diagnose({ visit_id: other.id });
  await expect(diagnose({ visit_id })).rejects.toMatchObject({ constraint: 'diagnosis_seq_once' });
  await expect(diagnose({ visit_id, seq: 0 })).rejects.toMatchObject({ constraint: 'diagnosis_seq_positive' });
  await expect(diagnose({ visit_id: '999' })).rejects.toMatchObject({ code: '23503' });
  await saveAs(db, ACTOR, (trx) => trx.updateTable('visits.diagnosis').set({ seq: sql<number>`3 - seq` }).where('visit_id', '=', visit_id).execute());
  expect(await db.selectFrom('visits.diagnosis').select('code').where('visit_id', '=', visit_id).orderBy('seq').execute()).toEqual([{ code: 'L200' }, { code: 'L309' }]);
  await saveAs(db, ACTOR, (trx) => trx.deleteFrom('visits.visit').where('id', '=', visit_id).execute());
  expect(await db.selectFrom('visits.diagnosis').select('visit_id').execute()).toEqual([{ visit_id: other.id }]);
});

test('診斷缺代碼、名稱或哪一種：新輸入的擋下；轉入的要標待確認。沒有代碼就不用寫哪一種', async () => {
  const { id: visit_id } = await add();
  const mark = { raw: '??', reason: '看不懂' };
  let seq = 0;
  for (const column of ['code', 'name', 'code_kind'] as const) {
    const required = { constraint: `diagnosis_${column}_required` };
    seq += 1;
    const missing = { visit_id, seq, [column]: null };
    await expect(diagnose(missing)).rejects.toMatchObject(required);
    await expect(diagnose({ ...missing, review: { [column]: mark } })).rejects.toMatchObject(required);
    await expect(diagnose({ ...missing, imported: true })).rejects.toMatchObject(required);
    await diagnose({ ...missing, imported: true, review: { [column]: mark } });
  }
  await diagnose({ visit_id, seq: 9, code: null, code_kind: null, imported: true, review: { code: mark } });
  await expect(diagnose({ visit_id, seq: 10, code_kind: 'icd10pcs' as 'icd10cm' })).rejects.toMatchObject({ constraint: 'diagnosis_code_kind_check' });
});
