import { fileURLToPath } from 'node:url';
import { asDay, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { type Insertable, type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { RegistrationTables } from '../src/server/tables.ts';

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
let database: TestDatabase;
let db: Kysely<RegistrationTables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<RegistrationTables>();
  await saveAs(db, ACTOR, async (trx) => {
    await sql`insert into accounts.staff (name, role) values ('測試醫師', 'doctor')`.execute(trx);
    await sql`insert into patients.patient (name, birth_date, sex) values ('虛構甲', '1980-01-01', 'male')`.execute(trx);
  });
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

type Registration = Insertable<RegistrationTables['registration.registration']>;
const REGISTRATION: Registration = { patient_id: '1', payer: 'nhi', visit_date: asDay('2026-12-27'), session: 'morning', room: '1', doctor_id: '1', status: 'waiting', registered_at: new Date() };
const add = (values: Partial<Registration> = {}) => saveAs(db, ACTOR, (trx) => trx.insertInto('registration.registration').values({ ...REGISTRATION, ...values }).returning('id').executeTakeFirstOrThrow());

test('病人狀態：候診、看診、完診', async () => {
  expect(await db.selectFrom('registration.status').selectAll().orderBy('seq').execute()).toEqual([
    { code: 'waiting', name: '候診', seq: 1, enabled: true }, { code: 'in_progress', name: '看診', seq: 2, enabled: true }, { code: 'done', name: '完診', seq: 3, enabled: true },
  ]);
  await expect(add({ status: 'paid' })).rejects.toMatchObject({ code: '23503', constraint: 'registration_status_fkey' });
});

test('同一天健保與純自費各一筆、以後的日期、沒有序號的都可以', async () => {
  await add();
  await add({ payer: 'self' });
  await add({ visit_date: asDay('2099-01-01') });
});

test.each<[string, Partial<Registration>, string]>([
  ['找不到病人', { patient_id: '999' }, 'registration_patient_id_fkey'],
  ['找不到醫師', { doctor_id: '999' }, 'registration_doctor_id_fkey'],
  ['不是健保也不是純自費', { payer: 'other' as 'self' }, 'registration_payer_check'],
  ['沒有的時段', { session: 'night' as 'morning' }, 'registration_session_check'],
  ['序號是 0', { queue_no: 0 }, 'registration_queue_no_positive'],
])('擋下：%s', async (_name, values, constraint) => {
  await expect(add(values)).rejects.toMatchObject({ constraint });
});

test.each(['session', 'doctor_id', 'registered_at'] as const)('%s 新輸入一定要有；轉入的可以空白，但要標待確認', async (column) => {
  const required = { constraint: `registration_${column}_required` };
  const review = { [column]: { raw: '', reason: '來源是空的' } };
  await expect(add({ [column]: null })).rejects.toMatchObject(required);
  await expect(add({ [column]: null, review })).rejects.toMatchObject(required);
  await expect(add({ [column]: null, imported: true })).rejects.toMatchObject(required);
  await add({ [column]: null, imported: true, review });
});

test('序號：同一天、同一時段、同一診不能重複；轉入的不檢查', async () => {
  const visit_date = asDay('2027-01-01');
  const once = { constraint: 'registration_queue_no_once' };
  const queued = { visit_date, queue_no: 1 };
  await add(queued);
  await expect(add(queued)).rejects.toMatchObject(once);
  await expect(add({ ...queued, payer: 'self' })).rejects.toMatchObject(once);
  await add({ ...queued, session: 'evening' });
  await add({ ...queued, room: '2' });
  await add({ ...queued, visit_date: asDay('2027-01-02') });
  await add({ ...queued, queue_no: 2 });
  await add({ ...queued, imported: true });
  await add({ ...queued, imported: true });
  // 都沒寫診別的算同一診。
  await add({ ...queued, room: null });
  await expect(add({ ...queued, room: null })).rejects.toMatchObject(once);
  await add({ ...queued, queue_no: null });
  await add({ ...queued, queue_no: null });
});

test('插號：序號可以一次對調，也可以往後順移；延後檢查時，最後還是重複就整個退回', async () => {
  const visit_date = asDay('2027-02-01');
  const ids: string[] = [];
  for (const queue_no of [1, 2, 3]) ids.push((await add({ visit_date, queue_no })).id);
  const day = () => db.selectFrom('registration.registration').select(['id', 'queue_no']).where('visit_date', '=', visit_date).orderBy('queue_no').execute();
  const change = (work: (id: number) => number, isDeferred: boolean) => saveAs(db, ACTOR, async (trx) => {
    if (isDeferred) await sql`set constraints all deferred`.execute(trx);
    for (const [index, id] of ids.entries()) await trx.updateTable('registration.registration').set({ queue_no: work(index + 1) }).where('id', '=', id).execute();
  });
  await saveAs(db, ACTOR, (trx) => trx.updateTable('registration.registration').set({ queue_no: sql<number>`queue_no + 1` }).where('visit_date', '=', visit_date).execute());
  expect((await day()).map(({ queue_no }) => queue_no)).toEqual([2, 3, 4]);
  await add({ visit_date, queue_no: 1 });
  // 一筆一筆改也可以，先延後檢查。
  await change((number) => [3, 2, 4][number - 1]!, true);
  expect((await day()).map(({ id }) => id).slice(1)).toEqual([ids[1], ids[0], ids[2]]);
  await expect(change((number) => [2, 3, 4][number - 1]!, false)).rejects.toMatchObject({ constraint: 'registration_queue_no_once' });
  await expect(change(() => 5, true)).rejects.toMatchObject({ constraint: 'registration_queue_no_once' });
  expect((await day()).map(({ queue_no }) => queue_no)).toEqual([1, 2, 3, 4]);
});
