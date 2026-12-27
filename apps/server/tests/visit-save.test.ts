// 就診底下的處方、費用、收付款：存檔時的檢查、兩邊同時存、刪除與更正（docs/tasks/database-tables.md〈第 3 段〉）。
import { fileURLToPath } from 'node:url';
import { type BillingTables, pendingPayments, visitBalances } from '@clinova/billing/server';
import { asDay, ChangedError, type Database, type DatabaseTransaction, deleteRow, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID, updateRow } from '@clinova/database';
import { deleteItem, type OrdersTables } from '@clinova/orders/server';
import type { PatientsTables } from '@clinova/patients/server';
import type { RegistrationTables } from '@clinova/registration/server';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import type { VisitsTables } from '@clinova/visits/server';
import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { changeStatus, correctRegistration, deleteOrderItem, deleteVisit, OtherVisitsError, register, saveVisit, VisitProblemsError } from '../src/visit-flow.ts';

type Tables = BillingTables & OrdersTables & PatientsTables & RegistrationTables & VisitsTables;
type Name = keyof Tables & string;
type Values = Record<string, unknown>;

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
const TODAY = asDay('2026-12-27');
let database: TestDatabase;
let db: Database;
let tables: Kysely<Tables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {});
  tables = db.withTables<Tables>();
  await save((trx) => sql`insert into accounts.staff (name, role) values ('測試醫師', 'doctor')`.execute(trx));
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

const save = <Result>(work: (trx: DatabaseTransaction) => Promise<Result>) => saveAs(db, ACTOR, work);
/** 表名是變數時，型別對不出是哪一張表：這裡只要編號與版本。 */
type Loose = Record<Name, { id: string; version: number } & Record<string, unknown>>;
const loose = (source: Kysely<Record<never, never>>) => source as unknown as Kysely<Loose>;
const add = async (trx: DatabaseTransaction, table: Name, values: Values) => (await loose(trx).insertInto(table).values(values as never).returning('id').executeTakeFirstOrThrow()).id as string;
const read = async (table: Name, id: string) => await loose(db).selectFrom(table).selectAll().where('id', '=', id as never).executeTakeFirst() as (Values & { id: string; version: number }) | undefined;
const row = async (table: Name, id: string) => (await read(table, id))!;
const edit = async (trx: DatabaseTransaction, table: Name, id: string, changes: Values) => updateRow(loose(trx) as never, table as never, await row(table, id), changes as never);

const addPatient = () => save((trx) => add(trx, 'patients.patient', { name: '虛構甲', birth_date: '1980-01-01', sex: 'male' }));
interface Visit { id: string; registration: string; key: { visit_id: string; patient_id: string; payer: 'nhi' | 'self'; visit_date: string } }
async function addVisit({ patient_id, payer = 'nhi', visit_date = TODAY }: { patient_id?: string; payer?: 'nhi' | 'self'; visit_date?: typeof TODAY } = {}): Promise<Visit> {
  const patient = patient_id ?? await addPatient();
  const registration = await save((trx) => register(trx, { patient_id: patient, payer, visit_date, session: 'morning', doctor_id: '1', status: 'waiting', registered_at: new Date() }));
  const { id } = await tables.selectFrom('visits.visit').select('id').where('registration_id', '=', registration).executeTakeFirstOrThrow();
  return { id, registration, key: { visit_id: id, patient_id: patient, payer, visit_date } };
}
/** 照規矩存：先占住就診，存完檢查。 */
const change = async <Result>(visit: Visit, work: (trx: DatabaseTransaction) => Promise<Result>) => {
  const seen = await row('visits.visit', visit.id);
  return save((trx) => saveVisit(trx, seen, () => work(trx)));
};
let seq = 0;
const item = (trx: DatabaseTransaction, { key }: Visit, values: Values = {}) => add(trx, 'orders.order_item', { ...key, seq: ++seq, kind: 'drug', funding: key.payer, name: '虛構藥', total: '9', prescriber_id: '1', ...values });
const sheet = (trx: DatabaseTransaction, { key }: Visit, times = 3) => add(trx, 'orders.prescription', { ...key, kind: 'chronic', times, total_days: 84, valid_to: '2027-12-31' });
const course = (trx: DatabaseTransaction, { key }: Visit) => add(trx, 'orders.course', { ...key, max_times: 6 });
const execute = (trx: DatabaseTransaction, { key }: Visit, order_item_id: string) => add(trx, 'orders.execution', { ...key, order_item_id, staff_id: '1' });
const dispense = (trx: DatabaseTransaction, { key }: Visit, values: Values) => add(trx, 'orders.dispensing', { ...key, visit_ref: key.visit_id, nth: 1, drug_name: '虛構藥', quantity: '9', dispensed_on: key.visit_date, ...values });
const charge = (trx: DatabaseTransaction, { key }: Visit, kind: string, values: Values = {}) => add(trx, 'billing.charge', { ...key, kind, category: '虛構分類', name: '虛構費用', amount: '50', ...values });
const pay = (trx: DatabaseTransaction, { key }: Visit, values: Values = {}) => add(trx, 'billing.payment', { ...key, visit_ref: key.visit_id, kind: 'charge', amount: '50', method: 'cash', paid_on: TODAY, paid_time: '10:00', received_by: '1', ...values });

/** 連續處方：第一次就診開的，和之後用它來領的另一次就診。 */
async function chronic(times = 3) {
  const first = await addVisit({ visit_date: asDay('2026-11-01') });
  const { prescription_id, order_item_id } = await change(first, async (trx) => {
    const prescription_id = await sheet(trx, first, times);
    return { prescription_id, order_item_id: await item(trx, first, { prescription_id }) };
  });
  return { first, later: await addVisit({ patient_id: first.key.patient_id }), prescription_id, order_item_id };
}
const problems = (...expected: string[]) => ({ name: 'VisitProblemsError', problems: expected.map((text) => expect.stringContaining(text)) });
const others = (...visits: Visit[]) => ({ name: 'OtherVisitsError', visits: visits.map(({ id, key }) => ({ visit_id: id, visit_date: key.visit_date, is_deleted: false })) });
/** 每張表現在有哪些：確認失敗的那次什麼都沒留下。 */
const everything = async () => {
  const names: Name[] = ['registration.registration', 'visits.visit', 'visits.diagnosis', 'orders.prescription', 'orders.course', 'orders.order_item', 'orders.execution', 'orders.dispensing', 'billing.charge', 'billing.payment'];
  return Promise.all(names.map((name) => loose(db).selectFrom(name).selectAll().orderBy('id').execute()));
};
async function unchanged(work: () => Promise<unknown>, error: object) {
  const before = await everything();
  await expect(work()).rejects.toMatchObject(error);
  expect(await everything()).toEqual(before);
}
/** 等到有連線卡在鎖上：確定後面那一個真的在等前面那一個。 */
async function untilWaiting() {
  for (let tries = 0; tries < 200; tries++) {
    const { rows } = await sql`select from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`.execute(db);
    if (rows.length) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error('沒有人在等');
}
/** 前面那一個做完 first 先不存，等後面那一個卡住了才存；回傳後面那一個的結果。 */
async function race<Result>(first: (trx: DatabaseTransaction) => Promise<unknown>, second: () => Promise<Result>, then?: (trx: DatabaseTransaction) => Promise<unknown>): Promise<PromiseSettledResult<Result>> {
  const results: Promise<PromiseSettledResult<Result>[]>[] = [];
  await save(async (trx) => {
    await first(trx);
    results.push(Promise.allSettled([second()]));
    await untilWaiting();
    await then?.(trx);
  });
  return (await results[0]!)[0]!;
}

test('健保點數掛在自費的項目上：擋下，連處方、執行、調劑都一樣；自費可以', async () => {
  const visit = await addVisit();
  const [self, nhi] = await change(visit, async (trx) => [await item(trx, visit, { funding: 'self' }), await item(trx, visit)]);
  await unchanged(() => change(visit, (trx) => charge(trx, visit, 'nhi_points', { order_item_id: self })), problems('健保點數'));
  await unchanged(() => change(visit, async (trx) => charge(trx, visit, 'nhi_points', { execution_id: await execute(trx, visit, self) })), problems('健保點數，卻連到自費的執行'));
  await unchanged(() => change(visit, async (trx) => charge(trx, visit, 'nhi_points', { dispensing_id: await dispense(trx, visit, { order_item_id: self }) })), problems('健保點數，卻連到自費的調劑'));
  await change(visit, async (trx) => {
    await charge(trx, visit, 'self', { order_item_id: self });
    await charge(trx, visit, 'nhi_points', { order_item_id: nhi });
  });
  // 已經算了點數，才把項目改成自費；別次就診算的點數也看得到。
  await unchanged(() => change(visit, (trx) => edit(trx, 'orders.order_item', nhi, { funding: 'self' })), problems('健保點數'));
  const { first, later, order_item_id } = await chronic();
  await change(later, async (trx) => charge(trx, later, 'nhi_points', { dispensing_id: await dispense(trx, later, { order_item_id, nth: 2 }) }));
  await unchanged(() => change(first, (trx) => edit(trx, 'orders.order_item', order_item_id, { funding: 'self' })), problems('健保點數'));
});

test('領的次數超過可調劑次數：擋下；沒有處方箋的只能領 1 次；之後把次數改少也擋', async () => {
  const { first, later, prescription_id, order_item_id } = await chronic(2);
  await change(first, (trx) => dispense(trx, first, { order_item_id, prescription_id }));
  await change(later, (trx) => dispense(trx, later, { order_item_id, prescription_id, nth: 2 }));
  await unchanged(() => change(later, (trx) => dispense(trx, later, { order_item_id, prescription_id, nth: 3 })), problems('第 3 次'));
  // 只寫了處方箋、只寫了處方，算法一樣。
  await unchanged(() => change(later, (trx) => dispense(trx, later, { prescription_id, nth: 3, imported: true })), problems('第 3 次'));
  await unchanged(() => change(later, (trx) => dispense(trx, later, { order_item_id, nth: 3 })), problems('第 3 次'));
  await unchanged(() => change(first, (trx) => edit(trx, 'orders.prescription', prescription_id, { times: 1, kind: 'general' })), problems('第 2 次'));
  const visit = await addVisit();
  await unchanged(() => change(visit, async (trx) => dispense(trx, visit, { order_item_id: await item(trx, visit), nth: 2 })), problems('第 2 次'));
  // 交付的：調劑只寫了處方箋，在別次就診領過，開立的那次改少了也看得到。
  const external = await chronic();
  await change(external.later, (trx) => dispense(trx, external.later, { prescription_id: external.prescription_id, nth: 3, imported: true }));
  await unchanged(() => change(external.first, (trx) => edit(trx, 'orders.prescription', external.prescription_id, { times: 2 })), problems('第 3 次'));
  // 處方箋上一項都沒有的也看得到。
  const bare = await addVisit();
  const alone = await change(bare, (trx) => sheet(trx, bare));
  const next = await addVisit({ patient_id: bare.key.patient_id });
  await change(next, (trx) => dispense(trx, next, { prescription_id: alone, nth: 3, imported: true }));
  await unchanged(() => change(bare, (trx) => edit(trx, 'orders.prescription', alone, { times: 2 })), problems('第 3 次'));
});

test('做的、領的處方，或項目連到的療程，不是同一位病人的：擋下', async () => {
  const [owner, stranger] = [await addVisit(), await addVisit()];
  const made = await change(owner, async (trx) => ({ order_item_id: await item(trx, owner), prescription_id: await sheet(trx, owner), course_id: await course(trx, owner) }));
  await unchanged(() => change(stranger, (trx) => execute(trx, stranger, made.order_item_id)), problems(`連到的處方 ${made.order_item_id} 不是同一位`));
  await unchanged(() => change(stranger, (trx) => dispense(trx, stranger, { order_item_id: made.order_item_id })), problems(`連到的處方 ${made.order_item_id} 不是同一位`));
  await unchanged(() => change(stranger, (trx) => dispense(trx, stranger, { prescription_id: made.prescription_id, imported: true })), problems(`連到的處方箋 ${made.prescription_id} 不是同一位`));
  await unchanged(() => change(stranger, (trx) => item(trx, stranger, { course_id: made.course_id })), problems(`連到的療程 ${made.course_id} 不是同一位`));
});

const merge = async (from: string, to: string | null) => save(async (trx) => edit(trx, 'patients.patient', from, { merged_into: to, merged_at: to === null ? null : new Date() }));
test('病歷合併前開的，合併後用另一個病歷號來做或領，連得到原本那一項；拆開之後那次就診還改得了', async () => {
  const { first, prescription_id, order_item_id } = await chronic();
  const course_id = await change(first, (trx) => course(trx, first));
  const other = await addVisit();
  await merge(first.key.patient_id, other.key.patient_id);
  await change(other, async (trx) => {
    await execute(trx, other, order_item_id);
    await dispense(trx, other, { order_item_id, prescription_id, nth: 2 });
    await item(trx, other, { course_id });
  });
  expect(await tables.selectFrom('orders.execution').select('patient_id').where('order_item_id', '=', order_item_id).execute()).toEqual([{ patient_id: other.key.patient_id }]);
  await merge(first.key.patient_id, null);
  // 本來就在的不擋，新弄出來的才擋。
  for (const visit of [first, other]) await change(visit, (trx) => charge(trx, visit, 'copay'));
  for (const work of [
    (trx: DatabaseTransaction) => execute(trx, other, order_item_id), (trx: DatabaseTransaction) => dispense(trx, other, { order_item_id, nth: 3 }),
    (trx: DatabaseTransaction) => dispense(trx, other, { prescription_id, imported: true }), (trx: DatabaseTransaction) => item(trx, other, { course_id }),
  ]) await unchanged(() => change(other, work), problems('不是同一位'));
});

test('診間改處方、櫃台同時加自費：後存的失敗，部分負擔不會變成兩筆', async () => {
  const visit = await addVisit();
  const seen = await row('visits.visit', visit.id);
  const doctor = (trx: DatabaseTransaction) => saveVisit(trx, seen, async () => { await item(trx, visit); await charge(trx, visit, 'copay'); });
  const counter = () => save((trx) => saveVisit(trx, seen, async () => { await charge(trx, visit, 'self'); await charge(trx, visit, 'copay'); }));
  expect(await race(doctor, counter)).toMatchObject({ status: 'rejected', reason: expect.any(ChangedError) });
  // 讀到的已經是舊的，再存一次也一樣。
  await expect(counter()).rejects.toBeInstanceOf(ChangedError);
  expect(await tables.selectFrom('billing.charge').select('kind').where('visit_id', '=', visit.id).execute()).toEqual([{ kind: 'copay' }]);
});

test('櫃台收錢或收押金，不影響醫師存檔；醫師存到一半也收得了，剛掛號還沒看也可以收押金', async () => {
  const visit = await addVisit();
  const seen = await row('visits.visit', visit.id);
  await save((trx) => pay(trx, visit, { kind: 'deposit' }));
  await save(async (trx) => {
    await saveVisit(trx, seen, async (claimed) => {
      await item(trx, visit);
      await updateRow(trx.withTables<VisitsTables>(), 'visits.visit', claimed, { chief_complaint: '虛構主訴' });
    });
    // 醫師那邊還沒存完：這裡會等的話，測試會卡到逾時。
    await save((other) => pay(other, visit));
  });
  expect(await row('visits.visit', visit.id)).toMatchObject({ chief_complaint: '虛構主訴' });
  expect(await tables.selectFrom('billing.payment').select('kind').where('visit_id', '=', visit.id).orderBy('id').execute()).toEqual([{ kind: 'deposit' }, { kind: 'charge' }]);
});

test('兩次就診同時存：一邊把次數改少、一邊來領，不管誰先，後到的都擋下', async () => {
  const shrink = async (trx: DatabaseTransaction, visit: Visit, prescription_id: string) => saveVisit(trx, await row('visits.visit', visit.id), () => edit(trx, 'orders.prescription', prescription_id, { times: 1 }));
  const take = async (trx: DatabaseTransaction, visit: Visit, order_item_id: string) => saveVisit(trx, await row('visits.visit', visit.id), () => dispense(trx, visit, { order_item_id, nth: 2 }));
  const one = await chronic();
  expect(await race((trx) => shrink(trx, one.first, one.prescription_id), () => save((trx) => take(trx, one.later, one.order_item_id)))).toMatchObject({ status: 'rejected', reason: problems('第 2 次') });
  const two = await chronic();
  expect(await race((trx) => take(trx, two.later, two.order_item_id), () => save((trx) => shrink(trx, two.first, two.prescription_id)))).toMatchObject({ status: 'rejected', reason: problems('第 2 次') });
  // 一邊把項目改成自費、一邊照健保算點數。
  const toSelf = async (trx: DatabaseTransaction, visit: Visit, order_item_id: string) => saveVisit(trx, await row('visits.visit', visit.id), () => edit(trx, 'orders.order_item', order_item_id, { funding: 'self' }));
  const count = async (trx: DatabaseTransaction, visit: Visit, order_item_id: string) => saveVisit(trx, await row('visits.visit', visit.id), async () => charge(trx, visit, 'nhi_points', { execution_id: await execute(trx, visit, order_item_id) }));
  const three = await chronic();
  expect(await race((trx) => toSelf(trx, three.first, three.order_item_id), () => save((trx) => count(trx, three.later, three.order_item_id)))).toMatchObject({ status: 'rejected', reason: problems('健保點數') });
  const four = await chronic();
  expect(await race((trx) => count(trx, four.later, four.order_item_id), () => save((trx) => toSelf(trx, four.first, four.order_item_id)))).toMatchObject({ status: 'rejected', reason: problems('健保點數') });
});

test('刪一項處方：連到它、它的執行、它的調劑的費用一起刪；發過的藥（和日期待確認的）留著，確定沒領的刪掉', async () => {
  const visit = await addVisit();
  const made = await change(visit, async (trx) => {
    const prescription_id = await sheet(trx, visit, 9);
    const order_item_id = await item(trx, visit, { prescription_id });
    const kept = await item(trx, visit);
    const execution_id = await execute(trx, visit, order_item_id);
    const give = (nth: number, values: Values = {}) => dispense(trx, visit, { order_item_id, prescription_id, nth, ...values });
    const review = { dispensed_on: { raw: '', reason: '不知道哪一天發的' } };
    const taken = await give(1);
    const unsure = await give(2, { dispensed_on: null, imported: true, review });
    const waiting = await give(3, { dispensed_on: null });
    const settled = await give(4, { dispensed_on: null, imported: true, review: { dispensed_on: { ...review.dispensed_on, resolved_at: '2026-12-27T10:00:00+08:00' } } });
    for (const link of [{ order_item_id }, { execution_id }, { dispensing_id: taken }, { dispensing_id: waiting }]) await charge(trx, visit, 'nhi_points', link);
    return { order_item_id, prescription_id, kept, execution_id, taken, unsure, waiting, settled, others: [await charge(trx, visit, 'nhi_points', { order_item_id: kept }), await charge(trx, visit, 'copay')] };
  });
  const seen = await row('visits.visit', visit.id);
  const order = await row('orders.order_item', made.order_item_id);
  await unchanged(() => save((trx) => deleteOrderItem(trx, { ...seen, version: seen.version - 1 }, order)), { name: 'ChangedError' });
  await unchanged(() => save((trx) => deleteOrderItem(trx, seen, { ...order, version: order.version + 1 })), { name: 'ChangedError' });
  await save((trx) => deleteOrderItem(trx, seen, order));
  expect((await tables.selectFrom('billing.charge').select('id').where('visit_id', '=', visit.id).orderBy('id').execute()).map(({ id }) => id)).toEqual(made.others);
  expect((await tables.selectFrom('orders.order_item').select('id').where('visit_id', '=', visit.id).execute()).map(({ id }) => id)).toEqual([made.kept]);
  for (const id of [made.taken, made.unsure]) expect(await row('orders.dispensing', id)).toMatchObject({ order_item_id: null, prescription_id: made.prescription_id, visit_id: visit.id, drug_name: '虛構藥' });
  for (const id of [made.waiting, made.settled]) expect(await read('orders.dispensing', id)).toBeUndefined();
  expect(await read('orders.execution', made.execution_id)).toBeUndefined();
  expect((await row('visits.visit', visit.id)).version).toBe(seen.version + 1);
});

test('別次就診做過或領過的處方刪不掉，列出是哪幾次；也不能拿別次就診的名義刪', async () => {
  const { first, later, order_item_id } = await chronic();
  const third = await addVisit({ patient_id: first.key.patient_id, visit_date: asDay('2026-12-01') });
  await change(later, (trx) => dispense(trx, later, { order_item_id, nth: 3 }));
  await change(third, async (trx) => { await dispense(trx, third, { order_item_id, nth: 2, dispensed_on: null }); await execute(trx, third, order_item_id); });
  const order = await row('orders.order_item', order_item_id);
  const seen = await row('visits.visit', first.id);
  await unchanged(() => save((trx) => deleteOrderItem(trx, seen, order)), others(third, later));
  await expect(save((trx) => deleteOrderItem(trx, seen, order))).rejects.toThrow('2026-12-01、2026-12-27');
  const spare = await change(first, (trx) => item(trx, first));
  // 同一次就診的其他項目沒有人用到，刪得掉。
  const unused = await change(first, (trx) => item(trx, first));
  const now = await row('visits.visit', first.id);
  await save(async (trx) => deleteOrderItem(trx, now, await row('orders.order_item', unused)));
  await unchanged(async () => { const [visit, other] = [await row('visits.visit', later.id), await row('orders.order_item', spare)]; return save((trx) => deleteOrderItem(trx, visit, other)); }, { name: 'ChangedError' });
  // 就算漏了先檢查，別次就診的執行也不會被一起刪掉。
  const executed = await change(first, (trx) => item(trx, first));
  await change(later, (trx) => execute(trx, later, executed));
  const stale = await row('orders.order_item', executed);
  await unchanged(() => save((trx) => deleteItem(trx, first.id, stale)), { constraint: 'execution_order_item_id_fkey' });
});

test('調劑沒有寫是哪一項處方：新輸入的擋下；轉入的放得下，但那張處方箋上的處方就不能刪', async () => {
  const { first, later, prescription_id, order_item_id } = await chronic();
  await unchanged(() => change(later, (trx) => dispense(trx, later, { prescription_id })), problems('沒有寫是哪一項'));
  // 處方箋也沒寫的一樣擋；本來有寫，後來清成空白也擋。
  await unchanged(() => change(later, (trx) => dispense(trx, later, {})), problems('沒有寫是哪一項'));
  const own = await addVisit();
  const given = await change(own, async (trx) => dispense(trx, own, { order_item_id: await item(trx, own) }));
  await unchanged(() => change(own, (trx) => edit(trx, 'orders.dispensing', given, { order_item_id: null })), problems('沒有寫是哪一項'));
  await change(later, (trx) => dispense(trx, later, { prescription_id, nth: 2, imported: true }));
  const [seen, order] = [await row('visits.visit', first.id), await row('orders.order_item', order_item_id)];
  await unchanged(() => save((trx) => deleteOrderItem(trx, seen, order)), others(later));
});

test('同一張處方箋的兩項：一項領過之後刪掉，另一項在別次就診照樣領得了；領了一項，不擋刪另一項', async () => {
  const { first, later, prescription_id, order_item_id } = await chronic();
  const [taken, spare] = await change(first, async (trx) => {
    const taken = await item(trx, first, { prescription_id });
    await dispense(trx, first, { prescription_id, order_item_id: taken });
    return [taken, await item(trx, first, { prescription_id })];
  });
  const remove = async (id: string) => {
    const [seen, order] = [await row('visits.visit', first.id), await row('orders.order_item', id)];
    await save((trx) => deleteOrderItem(trx, seen, order));
    expect(await read('orders.order_item', id)).toBeUndefined();
  };
  await remove(taken);
  await change(later, (trx) => dispense(trx, later, { prescription_id, order_item_id, nth: 2 }));
  await remove(spare);
});

test('發過藥的處方刪掉後，同一次存檔和之後都還改得了那次就診', async () => {
  const visit = await addVisit();
  const order_item_id = await change(visit, async (trx) => { const id = await item(trx, visit); await dispense(trx, visit, { order_item_id: id }); return id; });
  const [seen, order] = [await row('visits.visit', visit.id), await row('orders.order_item', order_item_id)];
  await save(async (trx) => {
    const version = await deleteOrderItem(trx, seen, order);
    await saveVisit(trx, { id: visit.id, version }, () => item(trx, visit));
  });
  await change(visit, (trx) => charge(trx, visit, 'copay'));
});

test('舊資料本來就超領的，次數改多還是不夠也存得了；它或掛錯的點數改連到另一項，照樣擋', async () => {
  const { first, prescription_id, order_item_id } = await chronic(4);
  const over = await change(first, (trx) => dispense(trx, first, { order_item_id, nth: 4 }));
  await save((trx) => edit(trx, 'orders.prescription', prescription_id, { times: 2 }));
  await change(first, (trx) => edit(trx, 'orders.prescription', prescription_id, { times: 3 }));
  const [one, two] = await change(first, async (trx) => [await item(trx, first, { funding: 'self' }), await item(trx, first, { funding: 'self' })]);
  await unchanged(() => change(first, (trx) => edit(trx, 'orders.dispensing', over, { order_item_id: one })), problems(`處方 ${one}）是第 4 次`));
  const wrong = await save((trx) => charge(trx, first, 'nhi_points', { order_item_id: one }));
  await unchanged(() => change(first, (trx) => edit(trx, 'billing.charge', wrong, { order_item_id: two })), problems(`自費的處方 ${two}`));
});

test('刪就診、刪處方、改狀態、更正、存檔中途改狀態，同時來也不會互相卡住：後到的等前一個，再看版本', async () => {
  const flows = {
    save: async (trx: DatabaseTransaction, visit: Visit, seen: Seen): Promise<unknown> => saveVisit(trx, seen.visit, async () => { await charge(trx, visit, 'copay'); await changeStatus(trx, seen.registration, 'in_progress'); }),
    remove: (trx: DatabaseTransaction, _visit: Visit, seen: Seen): Promise<unknown> => deleteVisit(trx, seen.registration, seen.visit),
    correct: (trx: DatabaseTransaction, _visit: Visit, seen: Seen): Promise<unknown> => correctRegistration(trx, seen.registration, { visit_date: asDay('2026-12-26') }),
    status: (trx: DatabaseTransaction, _visit: Visit, seen: Seen): Promise<unknown> => changeStatus(trx, seen.registration, 'done'),
    order: (trx: DatabaseTransaction, _visit: Visit, seen: Seen): Promise<unknown> => deleteOrderItem(trx, seen.visit, seen.order),
  };
  // 刪處方不動掛號，後到的改狀態、更正照樣成功。
  const apart = ['order,status', 'order,correct'];
  type Read = { id: string; version: number };
  type Seen = { visit: Read; registration: Read; order: Read };
  for (const [one, first] of Object.entries(flows)) {
    for (const [two, second] of Object.entries(flows)) {
      const visit = await addVisit();
      const order = await change(visit, (trx) => item(trx, visit));
      await save((trx) => edit(trx, 'visits.visit', visit.id, { doctor_id: '1' })); // 完診要有醫師
      const seen = { order: await row('orders.order_item', order), visit: await row('visits.visit', visit.id), registration: await row('registration.registration', visit.registration) };
      // 前一個只占到第一把鎖就停下來，等後面那個也開始了才往下做：順序相反的話，這裡就會互相卡住。
      const result = await race(async (trx) => { await sql`select from registration.registration where id = ${visit.registration} for update`.execute(trx); }, () => save((trx) => second(trx, visit, seen)), (trx) => first(trx, visit, seen));
      if (apart.includes(`${one},${two}`)) { expect(result, `${one} 先、${two} 後`).toMatchObject({ status: 'fulfilled' }); continue; }
      expect(result, `${one} 先、${two} 後`).toMatchObject({ status: 'rejected', reason: expect.any(ChangedError) });
      // 被資料庫取消的也是 ChangedError，但會帶著原因：那就是互相卡住了
      expect((result as PromiseRejectedResult).reason.cause, `${one} 先、${two} 後`).toBeUndefined();
    }
  }
});

/** 每一種紀錄都有的一次就診。 */
async function full() {
  const visit = await addVisit();
  const made = await change(visit, async (trx) => {
    const prescription_id = await sheet(trx, visit);
    const course_id = await course(trx, visit);
    const order_item_id = await item(trx, visit, { prescription_id, course_id });
    const execution_id = await execute(trx, visit, order_item_id);
    const taken = await dispense(trx, visit, { order_item_id, prescription_id });
    const waiting = await dispense(trx, visit, { order_item_id, prescription_id, nth: 2, dispensed_on: null });
    await add(trx, 'visits.diagnosis', { visit_id: visit.id, seq: 1, code_kind: 'icd10cm', code: 'FK00', name: '虛構診斷' });
    for (const link of [{ order_item_id }, { execution_id }, { dispensing_id: taken }]) await charge(trx, visit, 'nhi_points', link);
    await charge(trx, visit, 'copay');
    return { prescription_id, course_id, order_item_id, execution_id, taken, waiting };
  });
  const payments = [await save((trx) => pay(trx, visit)), await save((trx) => pay(trx, visit, { kind: 'deposit', amount: '500' })), await save((trx) => pay(trx, visit, { kind: 'deposit', amount: '300', refunded_on: TODAY }))];
  return { visit, ...made, payments };
}
const remove = async ({ id, registration }: Visit) => {
  const [seen, registered] = [await row('visits.visit', id), await row('registration.registration', registration)];
  return save((trx) => deleteVisit(trx, registered, seen));
};

test('刪就診：收付款與發過的藥還在，查得到病人、日期、健保或純自費；其他的都不見', async () => {
  const { visit, taken, payments } = await full();
  const again = await addVisit({ patient_id: visit.key.patient_id });
  await change(again, (trx) => charge(trx, again, 'copay'));
  // 收過錢的就診不能直接刪；只是漏了哪一步的，資料庫也擋。
  await expect(save((trx) => trx.withTables<VisitsTables>().deleteFrom('visits.visit').where('id', '=', visit.id).execute())).rejects.toMatchObject({ code: '23503' });
  const paidOnly = await addVisit();
  await save((trx) => pay(trx, paidOnly));
  await expect(save((trx) => trx.withTables<VisitsTables>().deleteFrom('visits.visit').where('id', '=', paidOnly.id).execute())).rejects.toMatchObject({ constraint: 'payment_same_as_visit' });
  await remove(visit);
  for (const table of ['visits.diagnosis', 'orders.prescription', 'orders.course', 'orders.order_item', 'orders.execution', 'orders.dispensing', 'billing.charge', 'billing.payment'] as const) {
    expect(await loose(db).selectFrom(table).select('id').where('visit_id', '=', visit.id as never).execute(), table).toEqual([]);
  }
  expect([await read('visits.visit', visit.id), await read('registration.registration', visit.registration)]).toEqual([undefined, undefined]);
  const left = { ...visit.key, visit_id: null, visit_ref: visit.id };
  expect(await tables.selectFrom('orders.dispensing').selectAll().where('visit_ref', '=', visit.id).execute()).toEqual([expect.objectContaining({ ...left, id: taken, order_item_id: null, prescription_id: null, drug_name: '虛構藥', quantity: '9' })]);
  for (const id of payments) expect(await row('billing.payment', id)).toMatchObject(left);
  // 留下的收款等人處理（已經退還的押金不用），不拿去抵同一位病人別次的欠款。
  expect((await pendingPayments(db)).filter(({ visit_ref }) => visit_ref === visit.id).map(({ id, amount }) => [id, amount])).toEqual([[payments[0], '50'], [payments[1], '500']]);
  expect((await visitBalances(db, [again.id])).get(again.id)).toEqual({ amount: '50', uncertain: false });
});

test('刪就診中間任何一步失敗：全部退回', async () => {
  const { visit } = await full();
  const steps: Name[] = ['billing.charge', 'orders.dispensing', 'orders.execution', 'orders.order_item', 'orders.prescription', 'orders.course', 'visits.visit', 'registration.registration'];
  await sql`create function public.broken() returns trigger language plpgsql as $$ begin raise exception '故意失敗' using errcode = 'P0099'; end $$`.execute(db);
  for (const table of [...steps, 'billing.payment' as const]) {
    // 收付款是改，不是刪。
    await sql`create trigger broken before ${sql.raw(table === 'billing.payment' ? 'update' : 'delete')} on ${sql.table(table)} for each row execute function public.broken()`.execute(db);
    await unchanged(() => remove(visit), { code: 'P0099' });
    await sql`drop trigger broken on ${sql.table(table)}`.execute(db);
  }
  await remove(visit);
});

test('刪就診也要帶讀到的版本：讀了之後有人存過，不管是掛號還是就診，都不刪', async () => {
  const { visit } = await full();
  const [seen, registered] = [await row('visits.visit', visit.id), await row('registration.registration', visit.registration)];
  await unchanged(() => save((trx) => deleteVisit(trx, registered, { ...seen, version: seen.version - 1 })), { name: 'ChangedError' });
  await unchanged(() => save((trx) => deleteVisit(trx, { ...registered, version: registered.version + 1 }, seen)), { name: 'ChangedError' });
  const other = await addVisit();
  await unchanged(async () => { const mixed = await row('registration.registration', other.registration); return save((trx) => deleteVisit(trx, mixed, seen)); }, { code: '23503' });
});

test('療程或連續處方已經在別次就診做過、領過：那次就診刪不掉；後面那幾次可以刪，原本的處方不動', async () => {
  const { first, later, prescription_id, order_item_id } = await chronic();
  const course_id = await change(first, (trx) => course(trx, first));
  const uses: ((trx: DatabaseTransaction) => Promise<string>)[] = [
    (trx) => dispense(trx, later, { order_item_id, prescription_id, nth: 2 }), (trx) => dispense(trx, later, { prescription_id, nth: 2, imported: true }), (trx) => execute(trx, later, order_item_id), (trx) => item(trx, later, { course_id }),
  ];
  const names: Name[] = ['orders.dispensing', 'orders.dispensing', 'orders.execution', 'orders.order_item'];
  for (const [index, use] of uses.entries()) {
    const id = await change(later, use);
    await unchanged(() => remove(first), others(later));
    const used = await row(names[index]!, id);
    await change(later, (trx) => deleteRow(loose(trx) as never, names[index] as never, used));
  }
  const taken = await change(later, uses[0]!);
  await remove(later);
  // 發過的藥還連著原本那一項：第 2 次領過了，不能再領一遍。
  expect(await row('orders.dispensing', taken)).toMatchObject({ visit_id: null, visit_ref: later.id, order_item_id, prescription_id });
  const again = await addVisit({ patient_id: first.key.patient_id });
  await expect(change(again, (trx) => dispense(trx, again, { order_item_id, prescription_id, nth: 2 }))).rejects.toMatchObject({ constraint: 'dispensing_nth_once' });
  const gone = [{ visit_id: later.id, visit_date: later.key.visit_date, is_deleted: true }];
  await unchanged(() => remove(first), { name: 'OtherVisitsError', visits: gone });
});

const correction = async (visit: Visit, changes: Parameters<typeof correctRegistration>[2]) => {
  const seen = await row('registration.registration', visit.registration);
  return save((trx) => correctRegistration(trx, seen, changes));
};
test('更正掛錯的病人、日期：處方、費用、調劑、收付款、療程都跟著改；版本不對就不改', async () => {
  const { visit, taken, waiting, prescription_id, course_id, order_item_id, execution_id, payments } = await full();
  const patient_id = await addPatient();
  const seen = await row('registration.registration', visit.registration);
  await unchanged(() => save((trx) => correctRegistration(trx, { ...seen, version: seen.version + 1 }, { patient_id })), { name: 'ChangedError' });
  expect(await correction(visit, { patient_id, visit_date: asDay('2026-12-26') })).toBe(seen.version + 1);
  const now = { patient_id, payer: 'nhi', visit_date: '2026-12-26' };
  const rows: [Name, string][] = [['visits.visit', visit.id], ['orders.prescription', prescription_id], ['orders.course', course_id], ['orders.order_item', order_item_id], ['orders.execution', execution_id],
    ['orders.dispensing', taken], ['orders.dispensing', waiting], ...payments.map((id): [Name, string] => ['billing.payment', id])];
  for (const [table, id] of rows) expect(await row(table, id), table).toMatchObject(now);
  const charges = await tables.selectFrom('billing.charge').select(['patient_id', 'payer', 'visit_date']).where('visit_id', '=', visit.id).execute();
  expect(charges).toEqual([now, now, now, now]);
});

test('更正病人：療程或連續處方在別次就診做過、領過的先擋下，更正後面那幾次也一樣；只改日期可以', async () => {
  const { first, later, prescription_id, order_item_id } = await chronic();
  const course_id = await change(first, (trx) => course(trx, first));
  const patient_id = await addPatient();
  const uses: [Name, (trx: DatabaseTransaction) => Promise<string>][] = [
    ['orders.dispensing', (trx) => dispense(trx, later, { order_item_id, nth: 2 })], ['orders.dispensing', (trx) => dispense(trx, later, { prescription_id, nth: 2, imported: true })],
    ['orders.execution', (trx) => execute(trx, later, order_item_id)], ['orders.order_item', (trx) => item(trx, later, { course_id })],
  ];
  for (const [name, use] of uses) {
    const id = await change(later, use);
    await unchanged(() => correction(first, { patient_id }), others(later));
    await unchanged(() => correction(later, { patient_id }), others(first));
    // 沒有真的換人的不擋。
    await correction(later, { patient_id: later.key.patient_id, visit_date: asDay('2026-12-28') });
    await correction(later, { visit_date: TODAY });
    const used = await row(name, id);
    await change(later, (trx) => deleteRow(loose(trx) as never, name as never, used));
  }
  await correction(first, { patient_id });
});

test('一邊來領、一邊更正病人：不管誰先，後到的都擋下', async () => {
  const take = async (trx: DatabaseTransaction, visit: Visit, order_item_id: string) => saveVisit(trx, await row('visits.visit', visit.id), () => dispense(trx, visit, { order_item_id, nth: 2 }));
  const patient_id = await addPatient();
  const one = await chronic();
  expect(await race((trx) => take(trx, one.later, one.order_item_id), () => correction(one.first, { patient_id }))).toMatchObject({ status: 'rejected', reason: expect.any(OtherVisitsError) });
  const two = await chronic();
  const seen = await row('registration.registration', two.first.registration);
  expect(await race((trx) => correctRegistration(trx, seen, { patient_id }), () => save((trx) => take(trx, two.later, two.order_item_id)))).toMatchObject({ status: 'rejected', reason: expect.any(VisitProblemsError) });
  // 沒有處方箋的執行、連到療程的項目也一樣。
  for (const use of [
    async (trx: DatabaseTransaction, later: Visit, made: { order_item_id: string }) => execute(trx, later, made.order_item_id),
    async (trx: DatabaseTransaction, later: Visit, made: { course_id: string }) => item(trx, later, { course_id: made.course_id }),
  ]) {
    const first = await addVisit();
    const later = await addVisit({ patient_id: first.key.patient_id });
    const made = await change(first, async (trx) => ({ order_item_id: await item(trx, first), course_id: await course(trx, first) }));
    const registered = await row('registration.registration', first.registration);
    expect(await race((trx) => correctRegistration(trx, registered, { patient_id }), () => change(later, (trx) => use(trx, later, made)))).toMatchObject({ status: 'rejected', reason: expect.any(VisitProblemsError) });
  }
});

test('把有健保項目、點數或部分負擔的掛號改成純自費：擋下；都是自費的可以', async () => {
  const [withItem, withPoints, withCopay, selfOnly] = [await addVisit(), await addVisit(), await addVisit(), await addVisit()];
  await change(withItem, (trx) => item(trx, withItem));
  await change(withPoints, (trx) => charge(trx, withPoints, 'nhi_points'));
  await change(withCopay, (trx) => charge(trx, withCopay, 'copay'));
  await change(selfOnly, async (trx) => charge(trx, selfOnly, 'self', { order_item_id: await item(trx, selfOnly, { funding: 'self' }) }));
  await unchanged(() => correction(withItem, { payer: 'self' }), { constraint: 'order_item_self_paid_only' });
  for (const visit of [withPoints, withCopay]) await unchanged(() => correction(visit, { payer: 'self' }), { constraint: 'charge_self_paid_only' });
  await correction(selfOnly, { payer: 'self' });
  expect(await tables.selectFrom('orders.order_item').select('payer').where('visit_id', '=', selfOnly.id).execute()).toEqual([{ payer: 'self' }]);
});
