import { fileURLToPath } from 'node:url';
import { asDay, type Database, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { type Insertable, type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type BillingTables, pendingPayments, visitBalances } from '../src/server/index.ts';

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
const DAY = asDay('2026-12-27');
let database: TestDatabase;
let plain: Database;
let db: Kysely<BillingTables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  plain = openDatabase(database.url, () => {});
  db = plain.withTables<BillingTables>();
  await saveAs(db, ACTOR, async (trx) => {
    await sql`insert into accounts.staff (name, role) values ('測試醫師', 'doctor')`.execute(trx);
    await sql`insert into patients.patient (name, birth_date, sex) values ('虛構甲', '1980-01-01', 'male'), ('虛構乙', '1980-01-01', 'male')`.execute(trx);
  });
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

type Charge = Insertable<BillingTables['billing.charge']>;
type Payment = Insertable<BillingTables['billing.payment']>;
const PENDING = { raw: '?', reason: '看不懂' };
async function addVisit(payer: 'nhi' | 'self' = 'nhi') {
  return saveAs(db, ACTOR, async (trx) => {
    const { rows: [registration] } = await sql<{ id: string }>`insert into registration.registration (patient_id, payer, visit_date, session, doctor_id, status, registered_at) values (1, ${payer}, ${DAY}, 'morning', 1, 'waiting', now()) returning id`.execute(trx);
    const { rows: [visit] } = await sql<{ id: string }>`insert into visits.visit (registration_id, patient_id, payer, visit_date) values (${registration!.id}, 1, ${payer}, ${DAY}) returning id`.execute(trx);
    return { visit_id: visit!.id, patient_id: '1', payer, visit_date: DAY };
  });
}
type Key = Awaited<ReturnType<typeof addVisit>>;
const charge = (key: Key, kind: Charge['kind'], amount: string | null, more: Partial<Charge> = {}) =>
  saveAs(db, ACTOR, (trx) => trx.insertInto('billing.charge').values({ ...key, kind, category: '虛構分類', name: '虛構費用', amount, ...more }).returning('id').executeTakeFirstOrThrow());
const pay = (key: Key, kind: Payment['kind'], amount: string | null, more: Partial<Payment> = {}) =>
  saveAs(db, ACTOR, (trx) => trx.insertInto('billing.payment').values({ ...key, visit_ref: key.visit_id, kind, amount, method: 'cash', paid_on: DAY, paid_time: '10:00', received_by: '1', ...more }).returning('id').executeTakeFirstOrThrow());
const balanceOf = async ({ visit_id }: Key) => (await visitBalances(plain, [visit_id])).get(visit_id);

test('純自費放點數或部分負擔：擋下；自費與減免可以', async () => {
  const key = await addVisit('self');
  for (const kind of ['nhi_points', 'copay', 'copay_government'] as const) await expect(charge(key, kind, '10')).rejects.toMatchObject({ constraint: 'charge_self_paid_only' });
  await charge(key, 'self', '10');
  await charge(key, 'discount', '10');
});

test('費用只能連到同一次就診的處方、執行、調劑，最多連一個', async () => {
  const [one, two] = [await addVisit(), await addVisit()];
  const records = await saveAs(db, ACTOR, async (trx) => {
    const id = async (query: ReturnType<typeof sql<{ id: string }>>) => (await query.execute(trx)).rows[0]!.id;
    const order_item_id = await id(sql`insert into orders.order_item (visit_id, patient_id, payer, visit_date, seq, kind, funding, name, total, prescriber_id) values (${one.visit_id}, 1, 'nhi', ${DAY}, 1, 'drug', 'nhi', '虛構藥', 1, 1) returning id`);
    return {
      order_item_id,
      execution_id: await id(sql`insert into orders.execution (order_item_id, visit_id, patient_id, payer, visit_date, staff_id) values (${order_item_id}, ${one.visit_id}, 1, 'nhi', ${DAY}, 1) returning id`),
      dispensing_id: await id(sql`insert into orders.dispensing (order_item_id, visit_ref, visit_id, patient_id, payer, visit_date, nth, drug_name, quantity) values (${order_item_id}, ${one.visit_id}, ${one.visit_id}, 1, 'nhi', ${DAY}, 1, '虛構藥', 1) returning id`),
    };
  });
  for (const [column, id] of Object.entries(records)) {
    await expect(charge(two, 'nhi_points', '10', { [column]: id })).rejects.toMatchObject({ constraint: `charge_same_visit_${column.replace('_id', '')}` });
    await charge(one, 'nhi_points', '10', { [column]: id });
  }
  const { order_item_id, execution_id, dispensing_id } = records;
  for (const two of [{ order_item_id, execution_id }, { order_item_id, dispensing_id }, { execution_id, dispensing_id }]) {
    await expect(charge(one, 'nhi_points', '10', two)).rejects.toMatchObject({ constraint: 'charge_one_link' });
  }
  await expect(charge({ ...one, patient_id: '2' }, 'copay', '10')).rejects.toMatchObject({ constraint: 'charge_same_as_visit' });
});

test('金額照原本的小數存，不能是負的；新輸入缺必填的擋下，轉入的要標待確認', async () => {
  const key = await addVisit();
  const { id } = await charge(key, 'nhi_points', '408.12345678');
  expect((await db.selectFrom('billing.charge').select('amount').where('id', '=', id).executeTakeFirstOrThrow()).amount).toBe('408.12345678');
  await expect(charge(key, 'copay', '-1')).rejects.toMatchObject({ constraint: 'amount_not_negative' });
  await expect(charge(key, 'copay', '1.123456789')).rejects.toMatchObject({ constraint: 'amount_scale' });
  const check = async (table: string, columns: string[], add: (more: object) => Promise<unknown>) => {
    for (const column of columns) {
      const constraint = `${table}_${column}_required`;
      await expect(add({ [column]: null })).rejects.toMatchObject({ constraint });
      await expect(add({ [column]: null, imported: true })).rejects.toMatchObject({ constraint });
      await add({ [column]: null, imported: true, review: { [column]: PENDING } });
    }
  };
  await check('charge', ['kind', 'category', 'name', 'amount'], (more) => charge(key, 'copay', '10', more));
  await check('payment', ['amount', 'method', 'paid_on', 'paid_time', 'received_by'], (more) => pay(key, 'charge', '10', more));
});

test('退還的內容只有押金能填，要有日期，不能早於收款', async () => {
  const key = await addVisit();
  const refund = { refunded_on: DAY, refunded_time: '10:00', refund_method: 'card', refunded_by: '1' } as const;
  for (const kind of ['charge', 'debt'] as const) {
    for (const [column, value] of Object.entries(refund)) await expect(pay(key, kind, '10', { [column]: value })).rejects.toMatchObject({ constraint: 'payment_refund_deposit_only' });
  }
  for (const { refunded_on: _, ...rest } of [refund]) {
    for (const [column, value] of Object.entries(rest)) await expect(pay(key, 'deposit', '10', { [column]: value })).rejects.toMatchObject({ constraint: 'payment_refund_needs_day' });
  }
  await expect(pay(key, 'deposit', '10', { ...refund, refunded_on: asDay('2026-12-26') })).rejects.toMatchObject({ constraint: 'payment_refund_after_paid' });
  await expect(pay(key, 'deposit', '10', { ...refund, refunded_time: '09:59' })).rejects.toMatchObject({ constraint: 'payment_refund_after_paid' });
  await pay(key, 'deposit', '10', refund);
  await pay(key, 'deposit', '10', { refunded_on: DAY });
  await pay(key, 'deposit', '10', { ...refund, refunded_on: asDay('2026-12-28'), refunded_time: '09:00' });
});

test('收付款：就診的編號和病人都要對', async () => {
  const [one, two] = [await addVisit(), await addVisit()];
  await expect(pay(one, 'charge', '10', { visit_ref: two.visit_id })).rejects.toMatchObject({ constraint: 'payment_visit_ref_same' });
  await expect(pay({ ...one, patient_id: '2' }, 'charge', '10')).rejects.toMatchObject({ constraint: 'payment_same_as_visit' });
  await expect(pay(one, 'charge', '10', { visit_id: null, patient_id: '999' })).rejects.toMatchObject({ constraint: 'payment_patient_id_fkey' });
});

test('欠款：健保的算部分負擔與自費，點數不算；扣掉減免、收費與還欠款', async () => {
  const key = await addVisit();
  await charge(key, 'nhi_points', '408.5');
  await charge(key, 'copay', '50');
  await charge(key, 'copay', '20');
  await charge(key, 'self', '100.5');
  await charge(key, 'discount', '30.5');
  expect(await balanceOf(key)).toEqual({ amount: '140', uncertain: false });
  await pay(key, 'charge', '90');
  expect(await balanceOf(key)).toEqual({ amount: '50', uncertain: false });
  await pay(key, 'debt', '30');
  await pay(key, 'debt', '20');
  expect(await balanceOf(key)).toEqual({ amount: '0', uncertain: false });
});

test('欠款：純自費、押金、政府代付、多收、什麼都沒有', async () => {
  const [self, deposit, government, over, empty] = [await addVisit('self'), await addVisit(), await addVisit(), await addVisit(), await addVisit()];
  await charge(self, 'self', '3000');
  await charge(self, 'discount', '500');
  await pay(self, 'charge', '1500');
  // 押金不管退了沒有，都不拿來抵。
  await charge(deposit, 'copay', '50');
  await pay(deposit, 'deposit', '500');
  await pay(deposit, 'deposit', '500', { refunded_on: DAY });
  // 政府代付的，病人不用付。
  await charge(government, 'copay_government', '50');
  await charge(government, 'self', '100');
  await charge(over, 'copay', '50');
  await pay(over, 'charge', '80');
  const balances = await visitBalances(plain, [self, deposit, government, over, empty].map(({ visit_id }) => visit_id));
  expect([self, deposit, government, over, empty].map(({ visit_id }) => balances.get(visit_id))).toEqual(['1000', '50', '100', '-30', '0'].map((amount) => ({ amount, uncertain: false })));
});

test('種類或金額待確認的，那次的欠款也標待確認；處理完就不標；不影響欠款的不標', async () => {
  const uncertain = async (add: (key: Key) => Promise<unknown>) => {
    const key = await addVisit();
    await charge(key, 'copay', '50');
    await add(key);
    return balanceOf(key);
  };
  const amount = { imported: true, review: { amount: PENDING } };
  const resolved = { imported: true, review: { amount: { ...PENDING, resolved_at: '2026-12-27T10:00:00+08:00' } } };
  expect(await uncertain((key) => charge(key, null, '10', { imported: true, review: { kind: PENDING } }))).toEqual({ amount: '50', uncertain: true });
  expect(await uncertain((key) => charge(key, 'copay', '10', { imported: true, review: { kind: PENDING } }))).toEqual({ amount: '60', uncertain: true });
  for (const kind of ['copay', 'self', 'discount'] as const) expect(await uncertain((key) => charge(key, kind, null, amount))).toEqual({ amount: '50', uncertain: true });
  expect(await uncertain((key) => charge(key, 'self', '10', amount))).toEqual({ amount: '60', uncertain: true });
  for (const kind of ['charge', 'debt'] as const) expect(await uncertain((key) => pay(key, kind, null, amount))).toEqual({ amount: '50', uncertain: true });
  expect(await uncertain((key) => pay(key, 'charge', '10', amount))).toEqual({ amount: '40', uncertain: true });
  expect(await uncertain((key) => charge(key, 'self', '10', resolved))).toEqual({ amount: '60', uncertain: false });
  expect(await uncertain((key) => charge(key, 'nhi_points', null, amount))).toEqual({ amount: '50', uncertain: false });
  expect(await uncertain((key) => pay(key, 'deposit', null, amount))).toEqual({ amount: '50', uncertain: false });
});

test('就診刪掉後留下的收款列成待處理，不拿去抵別次的欠款', async () => {
  const key = await addVisit();
  await charge(key, 'copay', '50');
  const { id } = await pay(key, 'charge', '50', { visit_id: null, visit_ref: '99999' });
  expect(await balanceOf(key)).toEqual({ amount: '50', uncertain: false });
  expect(await pendingPayments(plain)).toEqual([expect.objectContaining({ id, visit_ref: '99999', patient_id: '1', payer: 'nhi', visit_date: DAY, kind: 'charge', amount: '50' })]);
});
