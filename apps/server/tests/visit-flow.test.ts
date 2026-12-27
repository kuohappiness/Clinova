// 掛號、就診、病人三個模組接起來的規矩：一起存、一起退回，更正一路改到底，合併再拆開分得回去。
import { fileURLToPath } from 'node:url';
import { asDay, ChangedError, type Database, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID, updateRow } from '@clinova/database';
import type { PatientsTables } from '@clinova/patients/server';
import type { NewRegistration, RegistrationTables } from '@clinova/registration/server';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import type { VisitsTables } from '@clinova/visits/server';
import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { changeStatus, register } from '../src/visit-flow.ts';

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
let database: TestDatabase;
let db: Database;
let tables: Kysely<PatientsTables & RegistrationTables & VisitsTables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {});
  tables = db.withTables<PatientsTables & RegistrationTables & VisitsTables>();
  await saveAs(db, ACTOR, (trx) => sql`insert into accounts.staff (name, role) values ('測試醫師甲', 'doctor'), ('測試醫師乙', 'doctor')`.execute(trx));
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

const addPatient = async () => (await saveAs(tables, ACTOR, (trx) => trx.insertInto('patients.patient').values({ name: '虛構甲', birth_date: asDay('1980-01-01'), sex: 'male' }).returning('id').executeTakeFirstOrThrow())).id;
const REGISTRATION = { payer: 'nhi', visit_date: asDay('2026-12-27'), session: 'morning', doctor_id: '1', status: 'waiting', registered_at: new Date() } satisfies Partial<NewRegistration>;
const add = async (values: Partial<NewRegistration> = {}) => {
  const patient_id = values.patient_id ?? await addPatient();
  return saveAs(db, ACTOR, (trx) => register(trx, { ...REGISTRATION, ...values, patient_id }));
};
const registrationOf = (id: string) => tables.selectFrom('registration.registration').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const visitOf = (id: string) => tables.selectFrom('visits.visit').selectAll().where('registration_id', '=', id).executeTakeFirstOrThrow();
const editVisit = async (id: string, changes: object) => saveAs(tables, ACTOR, async (trx) => updateRow(trx, 'visits.visit', await visitOf(id), changes));
const editRegistration = async (id: string, changes: object) => saveAs(tables, ACTOR, async (trx) => updateRow(trx, 'registration.registration', await registrationOf(id), changes));
const change = (row: { id: string; version: number }, status: string) => saveAs(db, ACTOR, (trx) => changeStatus(trx, row, status));
const setStatus = async (id: string, status: string) => change(await registrationOf(id), status);
const count = async () => (await sql<{ count: number }>`select (select count(*) from registration.registration)::int + (select count(*) from visits.visit)::int as count`.execute(db)).rows[0]!.count;

test('掛號：同時有一筆空的就診，病人、健保或純自費、日期一樣，醫師空白', async () => {
  const patient_id = await addPatient();
  const id = await add({ patient_id, payer: 'self' });
  expect(await visitOf(id)).toMatchObject({ patient_id, payer: 'self', visit_date: '2026-12-27', doctor_id: null, started_at: null, completed_at: null, imported: false });
});

test('就診建立失敗，掛號也不留；掛號失敗，就診也沒有', async () => {
  const before = await count();
  await expect(add({ patient_id: '99999' })).rejects.toMatchObject({ code: '23503' });
  await saveAs(db, ACTOR, (trx) => sql`alter table visits.visit add constraint broken check (visit_date <> '2030-01-01')`.execute(trx));
  await expect(add({ visit_date: asDay('2030-01-01') })).rejects.toMatchObject({ constraint: 'broken' });
  expect(await count()).toBe(before);
});

test('轉入掛號時也建立空的就診；之後讀到來源的就診，更新原本那筆，缺的可以標待確認，另外新增的擋下', async () => {
  const review = { session: { raw: '', reason: '來源是空的' } };
  const id = await add({ imported: true, session: null, status: 'done', review });
  const visit = await visitOf(id);
  expect(visit).toMatchObject({ imported: true, completed_at: null });
  await editVisit(id, { completed_at: new Date(), chief_complaint: '虛構主訴', review: { doctor_id: { raw: 'ZZ', reason: '找不到這位醫師' } } });
  expect(await visitOf(id)).toMatchObject({ id: visit.id, chief_complaint: '虛構主訴', doctor_id: null });
  const { patient_id, payer, visit_date } = visit;
  await expect(saveAs(tables, ACTOR, (trx) => trx.insertInto('visits.visit').values({ registration_id: id, patient_id, payer, visit_date, imported: true }).execute())).rejects.toMatchObject({ constraint: 'visit_registration_once' });
});

test('看診前改掛另一位醫師，就診不會留下原本那位', async () => {
  const id = await add({ doctor_id: '1' });
  await editRegistration(id, { doctor_id: '2' });
  expect([(await registrationOf(id)).doctor_id, (await visitOf(id)).doctor_id]).toEqual(['2', null]);
});

test('改成完診時記下完診時間，改回來時清掉；再改成完診是新的時間', async () => {
  const id = await add();
  await setStatus(id, 'in_progress');
  await editVisit(id, { doctor_id: '1', started_at: new Date(Date.now() - 60_000) });
  expect((await visitOf(id)).completed_at).toBeNull();
  await setStatus(id, 'done');
  const first = (await visitOf(id)).completed_at!;
  expect(Math.abs(first.getTime() - Date.now())).toBeLessThan(60_000);
  // 已經完診的再存一次，時間不變。
  await setStatus(id, 'done');
  expect((await visitOf(id)).completed_at).toEqual(first);
  await setStatus(id, 'in_progress');
  expect(await visitOf(id)).toMatchObject({ completed_at: null, doctor_id: '1' });
  await setStatus(id, 'done');
  expect((await visitOf(id)).completed_at!.getTime()).toBeGreaterThan(first.getTime());
});

test('轉入的完診不知道幾點：再存一次完診也不會補成今天', async () => {
  const id = await add({ imported: true, status: 'done', visit_date: asDay('2020-01-01') });
  await editVisit(id, { doctor_id: '1' });
  await setStatus(id, 'done');
  expect((await visitOf(id)).completed_at).toBeNull();
});

test('可以和別的寫入放在同一次交易：後面失敗，掛號、狀態、完診時間都退回', async () => {
  const id = await add();
  await editVisit(id, { doctor_id: '1' });
  const before = await count();
  await expect(saveAs(db, ACTOR, async (trx) => {
    await register(trx, { ...REGISTRATION, patient_id: '1' });
    await changeStatus(trx, await registrationOf(id), 'done');
    throw new Error('對照沒寫成');
  })).rejects.toThrow('對照沒寫成');
  expect(await count()).toBe(before);
  expect([(await registrationOf(id)).status, (await visitOf(id)).completed_at]).toEqual(['waiting', null]);
});

test('改狀態失敗就整個退回：沒有醫師不能完診、沒有這種狀態、有人先改過', async () => {
  const id = await add();
  await expect(setStatus(id, 'done')).rejects.toMatchObject({ constraint: 'visit_doctor_id_required' });
  await expect(setStatus(id, 'unknown')).rejects.toMatchObject({ code: '23503' });
  const stale = await registrationOf(id);
  expect(await change(stale, 'in_progress')).toBe(stale.version + 1);
  await expect(change(stale, 'waiting')).rejects.toBeInstanceOf(ChangedError);
  expect([(await registrationOf(id)).status, (await visitOf(id)).completed_at]).toEqual(['in_progress', null]);
});

test('新掛號不能一開始就是完診：不然完診了卻沒有時間', async () => {
  const before = await count();
  await expect(add({ patient_id: '1', status: 'done' })).rejects.toThrow('完診');
  expect(await count()).toBe(before);
});

test('更正掛錯的病人、日期、健保或純自費：改掛號，就診跟著改，記得是誰改的；就診不能自己改', async () => {
  const id = await add();
  const patient_id = await addPatient();
  const counter = await saveAs(db, ACTOR, async (trx) => (await sql<{ id: string }>`insert into accounts.account (login_name) values ('counter') returning id`.execute(trx)).rows[0]!.id);
  const before = await visitOf(id);
  await saveAs(tables, { account: counter, host: '櫃台' }, async (trx) => updateRow(trx, 'registration.registration', await registrationOf(id), { patient_id, payer: 'self', visit_date: asDay('2026-12-26') }));
  expect(await visitOf(id)).toMatchObject({ id: before.id, patient_id, payer: 'self', visit_date: '2026-12-26', updated_by: counter, updated_host: '櫃台', version: before.version + 1 });
  await expect(editVisit(id, { patient_id: before.patient_id })).rejects.toMatchObject({ constraint: 'visit_same_as_registration' });
});

test('更正時就診放不下：掛號也不改，不會只改到一半', async () => {
  const id = await add();
  await editVisit(id, { copay_code: 'FAKE' });
  await expect(editRegistration(id, { payer: 'self' })).rejects.toMatchObject({ constraint: 'visit_nhi_only' });
  expect([(await registrationOf(id)).payer, (await visitOf(id)).payer]).toEqual(['nhi', 'nhi']);
});

test('合併再拆開：合併前後的就診都記在當時用的病歷號底下，拆開後各自回去；合併時用哪一份都查得到全部', async () => {
  const [one, two] = [await addPatient(), await addPatient()];
  const merge = async (merged_into: string | null) => saveAs(tables, ACTOR, async (trx) => {
    const row = await trx.selectFrom('patients.patient').select(['id', 'version']).where('id', '=', two).executeTakeFirstOrThrow();
    return updateRow(trx, 'patients.patient', row, { merged_into, merged_at: merged_into === null ? null : new Date() });
  });
  const visitsOf = async (id: string) => (await sql<{ registration_id: string }>`select registration_id from visits.visit where patient_id in (select patients.same_person_ids(${id})) order by id`.execute(db)).rows.map((row) => row.registration_id);
  const before = [await add({ patient_id: one }), await add({ patient_id: two })];
  await merge(one);
  const after = [await add({ patient_id: one }), await add({ patient_id: two })];
  const all = [...before, ...after];
  expect([await visitsOf(one), await visitsOf(two)]).toEqual([all, all]);
  await merge(null);
  expect([await visitsOf(one), await visitsOf(two)]).toEqual([[before[0], after[0]], [before[1], after[1]]]);
});

test('有就診的掛號、有掛號的病人不能直接刪', async () => {
  const id = await add();
  const { patient_id } = await registrationOf(id);
  await expect(saveAs(tables, ACTOR, (trx) => trx.deleteFrom('registration.registration').where('id', '=', id).execute())).rejects.toMatchObject({ code: '23503' });
  await expect(saveAs(tables, ACTOR, (trx) => trx.deleteFrom('patients.patient').where('id', '=', patient_id).execute())).rejects.toMatchObject({ code: '23503' });
});
