import { fileURLToPath } from 'node:url';
import { asDay, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { type Insertable, type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { OrdersTables } from '../src/server/tables.ts';

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
const DAY = asDay('2026-12-27');
let database: TestDatabase;
let db: Kysely<OrdersTables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<OrdersTables>();
  await saveAs(db, ACTOR, async (trx) => {
    await sql`insert into accounts.staff (name, role) values ('測試醫師', 'doctor')`.execute(trx);
    await sql`insert into patients.patient (name, birth_date, sex) values ('虛構甲', '1980-01-01', 'male'), ('虛構乙', '1980-01-01', 'male')`.execute(trx);
    await sql`insert into codes.local_item (kind, short_code, name) values ('drug', 'FK1', '虛構藥')`.execute(trx);
  });
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

const PENDING = { raw: '?', reason: '看不懂' };
/** 每次都是新的一次就診，回傳每張表都要抄的那四欄。 */
async function addVisit(payer: 'nhi' | 'self' = 'nhi') {
  return saveAs(db, ACTOR, async (trx) => {
    const { rows: [registration] } = await sql<{ id: string }>`insert into registration.registration (patient_id, payer, visit_date, session, doctor_id, status, registered_at) values (1, ${payer}, ${DAY}, 'morning', 1, 'waiting', now()) returning id`.execute(trx);
    const { rows: [visit] } = await sql<{ id: string }>`insert into visits.visit (registration_id, patient_id, payer, visit_date) values (${registration!.id}, 1, ${payer}, ${DAY}) returning id`.execute(trx);
    return { visit_id: visit!.id, patient_id: '1', payer, visit_date: DAY };
  });
}
type Key = Awaited<ReturnType<typeof addVisit>>;
type Name = keyof OrdersTables;
const insert = <T extends Name>(table: T, values: Insertable<OrdersTables[T]>) =>
  saveAs(db, ACTOR, (trx) => (trx as unknown as Kysely<{ any_table: { id: string } }>).insertInto(table as 'any_table').values(values as never).returning('id').executeTakeFirstOrThrow()).then(({ id }) => id);
const item = (key: Key, values: object = {}) => insert('orders.order_item', { ...key, seq: 1, kind: 'drug', funding: key.payer, name: '虛構藥', total: '9', prescriber_id: '1', ...values });
const sheet = (key: Key, values: object = {}) => insert('orders.prescription', { ...key, kind: 'chronic', times: 3, total_days: 84, valid_to: asDay('2027-03-20'), ...values });
const dispense = (key: Key, values: object = {}) => insert('orders.dispensing', { ...key, visit_ref: key.visit_id, nth: 1, drug_name: '虛構藥', quantity: '9', ...values });

test('每張表的病人、健保或純自費、日期都要和就診一樣', async () => {
  const key = await addVisit();
  const order_item_id = await item(key);
  for (const wrong of [{ patient_id: '2' }, { payer: 'self' as const, funding: 'self' }, { visit_date: asDay('2026-12-26') }]) {
    const { funding: _, ...four } = { funding: '', ...wrong };
    const bad = { ...key, ...four };
    await expect(item(bad, { seq: 2, ...wrong })).rejects.toMatchObject({ constraint: 'order_item_same_as_visit' });
    await expect(sheet(bad)).rejects.toMatchObject({ constraint: 'prescription_same_as_visit' });
    await expect(insert('orders.course', { ...bad, max_times: 6 })).rejects.toMatchObject({ constraint: 'course_same_as_visit' });
    await expect(insert('orders.execution', { ...bad, order_item_id, staff_id: '1' })).rejects.toMatchObject({ constraint: 'execution_same_as_visit' });
    await expect(dispense(bad)).rejects.toMatchObject({ constraint: 'dispensing_same_as_visit' });
  }
});

test('純自費放健保的項目：擋下；健保那一筆放得下自費項目', async () => {
  await expect(item(await addVisit('self'), { funding: 'nhi' })).rejects.toMatchObject({ constraint: 'order_item_self_paid_only' });
  const key = await addVisit();
  await item(key);
  await item(key, { seq: 2, funding: 'self' });
  expect(await db.selectFrom('orders.order_item').select('funding').where('visit_id', '=', key.visit_id).orderBy('seq').execute()).toEqual([{ funding: 'nhi' }, { funding: 'self' }]);
});

test('調劑方式只有藥品才有，交付的一定要有處方箋；轉入的不檢查', async () => {
  const key = await addVisit();
  await expect(item(key, { kind: 'procedure', dispense_by: 'own' })).rejects.toMatchObject({ constraint: 'order_item_dispense_drug_only' });
  await expect(item(key, { dispense_by: 'external' })).rejects.toMatchObject({ constraint: 'order_item_external_needs_prescription' });
  await item(key, { seq: 1, dispense_by: 'own' });
  await item(key, { seq: 2, dispense_by: 'external', prescription_id: await sheet(key) });
  await item(key, { seq: 3, kind: 'procedure', dispense_by: 'external', imported: true });
});

test('處方箋要是同一次就診開的；一般的只能領 1 次；有效期限不能早於開立日', async () => {
  const [one, two] = [await addVisit(), await addVisit()];
  await expect(item(one, { prescription_id: await sheet(two) })).rejects.toMatchObject({ constraint: 'order_item_same_visit_prescription' });
  await expect(sheet(one, { kind: 'general', times: 2 })).rejects.toMatchObject({ constraint: 'prescription_general_once' });
  await sheet(one, { kind: 'general', times: 1, valid_to: DAY });
  await expect(sheet(one, { valid_to: asDay('2026-12-26') })).rejects.toMatchObject({ constraint: 'prescription_valid_after_visit' });
  await expect(sheet(one, { times: 0 })).rejects.toMatchObject({ constraint: 'prescription_times_positive' });
  await expect(sheet(one, { total_days: 0 })).rejects.toMatchObject({ constraint: 'prescription_total_days_positive' });
  await expect(insert('orders.course', { ...one, max_times: 0 })).rejects.toMatchObject({ constraint: 'course_max_times_positive' });
});

test('順序不能重複，可以一次對調；天數 1 到 999；管制級別 1 到 4', async () => {
  const key = await addVisit();
  await item(key, { days: 1, controlled_level: 4 });
  await expect(item(key)).rejects.toMatchObject({ constraint: 'order_item_seq_once' });
  await item(key, { seq: 2, days: 999, controlled_level: 1 });
  for (const days of [0, 1000]) await expect(item(key, { seq: 3, days })).rejects.toMatchObject({ constraint: 'order_item_days_range' });
  for (const controlled_level of [0, 5]) await expect(item(key, { seq: 3, controlled_level })).rejects.toMatchObject({ constraint: 'order_item_controlled_level_range' });
  await expect(item(key, { seq: 0 })).rejects.toMatchObject({ constraint: 'order_item_seq_positive' });
  await saveAs(db, ACTOR, async (trx) => {
    await sql`set constraints orders.order_item_seq_once deferred`.execute(trx);
    await sql`update orders.order_item set seq = 3 - seq where visit_id = ${key.visit_id}`.execute(trx);
  });
  expect((await db.selectFrom('orders.order_item').select('days').where('visit_id', '=', key.visit_id).orderBy('seq').execute()).map(({ days }) => days)).toEqual([999, 1]);
});

test('總量照原本的小數存；負的、太多位的擋下', async () => {
  const key = await addVisit();
  const id = await item(key, { total: '0.33333333' });
  expect(await db.selectFrom('orders.order_item').select('total').where('id', '=', id).executeTakeFirst()).toEqual({ total: '0.33333333' });
  for (const total of ['-1', '0.333333333', 'NaN']) await expect(item(key, { seq: 2, total })).rejects.toMatchObject({ code: '23514' });
});

test('執行可以在別次就診；結束不能早於開始；還有執行或調劑的處方不能直接刪', async () => {
  const [first, later] = [await addVisit(), await addVisit()];
  const order_item_id = await item(first, { kind: 'procedure' });
  const remove = () => saveAs(db, ACTOR, (trx) => trx.deleteFrom('orders.order_item').where('id', '=', order_item_id).execute());
  const run = { ...later, order_item_id, staff_id: '1', started_at: new Date('2026-12-27T10:00:00+08:00') };
  await expect(insert('orders.execution', { ...run, ended_at: new Date('2026-12-27T09:59:00+08:00') })).rejects.toMatchObject({ constraint: 'execution_ended_after_started' });
  const execution = await insert('orders.execution', { ...run, ended_at: new Date('2026-12-27T10:30:00+08:00') });
  await expect(remove()).rejects.toMatchObject({ constraint: 'execution_order_item_id_fkey' });
  await saveAs(db, ACTOR, (trx) => trx.deleteFrom('orders.execution').where('id', '=', execution).execute());
  await dispense(later, { order_item_id });
  await expect(remove()).rejects.toMatchObject({ constraint: 'dispensing_order_item_id_fkey' });
});

test('同一項的同一次不能領兩遍；一張處方箋沒有寫到哪一項的，可以一次領好幾種', async () => {
  const key = await addVisit();
  const order_item_id = await item(key);
  await dispense(key, { order_item_id });
  await expect(dispense(key, { order_item_id })).rejects.toMatchObject({ constraint: 'dispensing_nth_once' });
  await dispense(key, { order_item_id, nth: 2 });
  await expect(dispense(key, { order_item_id, nth: 0 })).rejects.toMatchObject({ constraint: 'dispensing_nth_positive' });
  const prescription_id = await sheet(key);
  await dispense(key, { prescription_id });
  await dispense(key, { prescription_id, drug_name: '另一種虛構藥' });
});

test('調劑：有時刻要有日期；就診的編號要一樣，就診清掉後還留著是誰的', async () => {
  const [key, other] = [await addVisit(), await addVisit()];
  await expect(dispense(key, { dispensed_time: '10:00' })).rejects.toMatchObject({ constraint: 'dispensing_time_needs_day' });
  await expect(dispense(key, { visit_ref: other.visit_id })).rejects.toMatchObject({ constraint: 'dispensing_visit_ref_same' });
  await expect(dispense(key, { days: 0 })).rejects.toMatchObject({ constraint: 'dispensing_days_positive' });
  await expect(dispense(key, { controlled_level: 5 })).rejects.toMatchObject({ constraint: 'dispensing_controlled_level_range' });
  await expect(dispense(key, { visit_id: null, patient_id: '999' })).rejects.toMatchObject({ constraint: 'dispensing_patient_id_fkey' });
  await dispense(key, { visit_id: null, dispensed_on: DAY, dispensed_time: '10:00' });
});

test.each([
  ['orders.order_item', { seq: 1, kind: 'drug', funding: 'nhi', name: '虛構藥', total: '9', prescriber_id: '1' }, ['kind', 'funding', 'name', 'total', 'prescriber_id']],
  ['orders.prescription', { kind: 'general', times: 1, total_days: 3, valid_to: DAY }, ['total_days', 'valid_to']],
  ['orders.course', { max_times: 6 }, ['max_times']],
  ['orders.dispensing', { nth: 1, drug_name: '虛構藥', quantity: '9' }, ['drug_name', 'quantity']],
  ['orders.execution', { staff_id: '1' }, ['staff_id']],
] as const)('%s：新輸入缺必填的擋下；轉入的可以空白，但要標待確認', async (table, full, required) => {
  const key = await addVisit();
  const base = { ...key, ...full, ...(table === 'orders.dispensing' && { visit_ref: key.visit_id }), ...(table === 'orders.execution' && { order_item_id: await item(key, { seq: 9 }) }) };
  for (const column of required) {
    const constraint = `${table.split('.')[1]}_${column}_required`;
    const add = (more: object) => insert(table, { ...base, [column]: null, ...more } as never);
    await expect(add({})).rejects.toMatchObject({ constraint });
    await expect(add({ review: { [column]: PENDING } })).rejects.toMatchObject({ constraint });
    await expect(add({ imported: true })).rejects.toMatchObject({ constraint });
    const id = await add({ imported: true, review: { [column]: PENDING } });
    await saveAs(db, ACTOR, (trx) => sql`delete from ${sql.table(table)} where id = ${id}`.execute(trx));
  }
});

test('常用組合：順序不能重複，可以對調；刪掉組合，內容跟著刪', async () => {
  const set_id = await insert('orders.item_set', { name: '虛構組合', owner_id: '1' });
  const line = (seq: number, values: object = {}) => insert('orders.item_set_line', { set_id, seq, local_item_id: '1', ...values });
  await line(1);
  await expect(line(1)).rejects.toMatchObject({ constraint: 'item_set_line_seq_once' });
  await expect(line(0)).rejects.toMatchObject({ constraint: 'item_set_line_seq_positive' });
  await expect(line(2, { days: 0 })).rejects.toMatchObject({ constraint: 'item_set_line_days_positive' });
  await expect(line(2, { local_item_id: '999' })).rejects.toMatchObject({ constraint: 'item_set_line_local_item_id_fkey' });
  await line(2);
  await saveAs(db, ACTOR, async (trx) => {
    await sql`set constraints orders.item_set_line_seq_once deferred`.execute(trx);
    await sql`update orders.item_set_line set seq = 3 - seq where set_id = ${set_id}`.execute(trx);
  });
  await saveAs(db, ACTOR, (trx) => trx.deleteFrom('orders.item_set').where('id', '=', set_id).execute());
  expect(await db.selectFrom('orders.item_set_line').select('id').where('set_id', '=', set_id).execute()).toEqual([]);
});
