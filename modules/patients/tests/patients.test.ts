import { fileURLToPath } from 'node:url';
import { asDay, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID, updateRow } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { type Insertable, type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { PatientsTables } from '../src/server/tables.ts';

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
let database: TestDatabase;
let db: Kysely<PatientsTables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<PatientsTables>();
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

type Values<Table extends keyof PatientsTables> = Insertable<PatientsTables[Table]>;
const add = <Table extends keyof PatientsTables>(table: Table, values: Values<Table>) =>
  saveAs(db, ACTOR, (trx) => trx.insertInto(table).values(values as never).returning('id').executeTakeFirstOrThrow());
const PATIENT = { name: '虛構甲', birth_date: asDay('1980-01-01'), sex: 'male' } satisfies Values<'patients.patient'>;
const addPatient = async (values: Partial<Values<'patients.patient'>> = {}) => (await add('patients.patient', { ...PATIENT, ...values })).id;
const patient = (id: string) => db.selectFrom('patients.patient').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const addNumber = (patient_id: string, value: string, kind: Values<'patients.patient_number'>['kind'] = 'national_id', ended_on: string | null = null) =>
  add('patients.patient_number', { patient_id, kind, value, ended_on: ended_on === null ? null : asDay(ended_on) });

test('今天用台北時間：和連線的時區無關，台北過了午夜就換一天', async () => {
  const today = async (moment: string) => (await sql<{ day: string }>`select core.today(${moment}::timestamptz)::text as day`.execute(db)).rows[0]!.day;
  expect([await today('2026-12-27T15:59:59Z'), await today('2026-12-27T16:00:00Z')]).toEqual(['2026-12-27', '2026-12-28']);
  const taipei = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
  for (const zone of ['Pacific/Kiritimati', 'Etc/GMT+12']) {
    const day = await db.transaction().execute(async (trx) => {
      await sql`select set_config('TimeZone', ${zone}, true)`.execute(trx);
      return (await sql<{ day: string }>`select core.today()::text as day`.execute(trx)).rows[0]!.day;
    });
    expect(day, zone).toBe(taipei);
  }
});

test('生日：今天可以，明天擋下', async () => {
  const { rows: [day] } = await sql<{ today: string; tomorrow: string }>`select core.today()::text as today, (core.today() + 1)::text as tomorrow`.execute(db);
  await addPatient({ birth_date: asDay(day!.today) });
  await expect(addPatient({ birth_date: asDay(day!.tomorrow) })).rejects.toMatchObject({ constraint: 'patient_birth_date_not_future' });
});

test.each<[string, Partial<Values<'patients.patient'>>, NonNullable<Values<'patients.patient'>['review']>]>([
  ['缺生日', { birth_date: null }, { birth_date: { raw: '', reason: '來源是空的' } }],
  ['生日的日期不存在', { birth_date: null }, { birth_date: { raw: '089.13.40', reason: '日期不存在' } }],
  ['姓名有字顯示不出來', { name: '虛構\ue000' }, { name: { raw: '虛構\ue000', reason: '有字顯示不出來' } }],
  ['沒有姓名', { name: null }, { name: { raw: '', reason: '來源是空的' } }],
  ['看不懂的性別', { sex: null }, { sex: { raw: '9', reason: '看不懂的代碼' } }],
])('舊資料放得下，查得到原本的內容：%s；新輸入的、沒標待確認的擋下', async (_name, values, review) => {
  const id = await addPatient({ ...values, imported: true, review });
  expect(await patient(id)).toMatchObject({ ...values, imported: true, review });
  const [column] = Object.keys(review) as [keyof typeof PATIENT];
  if (values[column] !== null) return;
  const required = { constraint: `patient_${column}_required` };
  await expect(addPatient(values)).rejects.toMatchObject(required);
  await expect(addPatient({ ...values, review })).rejects.toMatchObject(required);
  await expect(addPatient({ ...values, imported: true })).rejects.toMatchObject(required);
});

test('病人擋下：沒有的性別、負的掛號費；免掛號費存 0', async () => {
  await expect(addPatient({ sex: 'unknown' as 'other' })).rejects.toMatchObject({ constraint: 'patient_sex_check' });
  await expect(addPatient({ registration_fee: '-1' })).rejects.toMatchObject({ code: '23514' });
  expect(await patient(await addPatient({ registration_fee: '0' }))).toMatchObject({ registration_fee: '0' });
});

test('病歷號不能重複，換掉的也不能給別人；同時只有一個現在用的', async () => {
  const [one, two] = [await addPatient(), await addPatient()];
  const old = await addNumber(one, '9001', 'chart');
  const once = { constraint: 'patient_number_chart_once' };
  await expect(addNumber(two, '9001', 'chart')).rejects.toMatchObject(once);
  await expect(addNumber(one, '9002', 'chart')).rejects.toMatchObject({ constraint: 'patient_number_one_current_chart' });
  await saveAs(db, ACTOR, (trx) => updateRow(trx, 'patients.patient_number', { id: old.id, version: 1 }, { ended_on: asDay('2026-01-01') }));
  await addNumber(one, '9002', 'chart');
  await addNumber(one, '9000', 'chart', '2020-01-01');
  await expect(addNumber(two, '9001', 'chart')).rejects.toMatchObject(once);
  await addNumber(two, '9003', 'chart');
});

test('轉入的舊病歷號不知道哪天換掉：標待確認就放得下，不佔現在用的那一個；處理完就要有日期', async () => {
  const id = await addPatient();
  const current = { constraint: 'patient_number_one_current_chart' };
  const old = (value: string, more: object) => add('patients.patient_number', { patient_id: id, kind: 'chart', value, ...more });
  const review = { ended_on: { raw: '', reason: '不知道哪天換掉的' } };
  await addNumber(id, '9010', 'chart');
  const { id: number } = await old('9011', { imported: true, review });
  await old('9012', { imported: true, review });
  await expect(old('9013', { imported: true })).rejects.toMatchObject(current);
  await expect(old('9013', { review })).rejects.toMatchObject(current);
  const resolved = { ended_on: { ...review.ended_on, resolved_at: '2026-12-27T09:00:00+08:00' } };
  await expect(saveAs(db, ACTOR, (trx) => updateRow(trx, 'patients.patient_number', { id: number, version: 1 }, { review: resolved }))).rejects.toMatchObject(current);
});

test('證件號碼：兩位病人可以同號，也可以好幾個；有小寫擋下，病歷號可以有小寫', async () => {
  const [one, two] = [await addPatient(), await addPatient()];
  for (const kind of ['national_id', 'resident_id', 'passport', 'other'] as const) {
    await addNumber(one, 'FAKE001', kind);
    await addNumber(two, 'FAKE001', kind);
    await expect(addNumber(one, 'FAKe001', kind)).rejects.toMatchObject({ constraint: 'patient_number_id_upper' });
  }
  await addNumber(one, 'old-1', 'chart');
  await expect(addNumber(one, 'X', 'unknown' as 'other')).rejects.toMatchObject({ constraint: 'patient_number_kind_check' });
  await expect(addNumber('99999', 'X')).rejects.toMatchObject({ code: '23503' });
});

test('聯絡方式的順序：同一種不能重複，可以一次對調', async () => {
  const patient_id = await addPatient();
  const phone = { patient_id, kind: 'phone', value: '00-0000-0001', seq: 1 } satisfies Values<'patients.contact'>;
  await add('patients.contact', phone);
  await add('patients.contact', { ...phone, seq: 2, value: '00-0000-0002' });
  await add('patients.contact', { ...phone, kind: 'address', value: '虛構市範例路 1 號' });
  await expect(add('patients.contact', phone)).rejects.toMatchObject({ constraint: 'contact_seq_once' });
  await expect(add('patients.contact', { ...phone, seq: 0 })).rejects.toMatchObject({ constraint: 'contact_seq_positive' });
  await expect(add('patients.contact', { ...phone, seq: 3, kind: 'fax' as 'phone' })).rejects.toMatchObject({ constraint: 'contact_kind_check' });
  await saveAs(db, ACTOR, (trx) => trx.updateTable('patients.contact').set({ seq: sql<number>`3 - seq` }).where('patient_id', '=', patient_id).where('kind', '=', 'phone').execute());
  expect(await db.selectFrom('patients.contact').select('value').where('patient_id', '=', patient_id).where('kind', '=', 'phone').orderBy('seq').execute())
    .toEqual([{ value: '00-0000-0002' }, { value: '00-0000-0001' }]);
});

test('過敏與特殊身分存得進去；身分結束早於開始擋下', async () => {
  const patient_id = await addPatient();
  await add('patients.allergy', { patient_id, substance: '虛構藥甲\n虛構藥乙', reaction: '起疹子' });
  const status = { patient_id, kind: '健保身分', code: '01', valid_from: asDay('2026-01-02') } satisfies Values<'patients.special_status'>;
  await add('patients.special_status', status);
  await add('patients.special_status', { ...status, kind: '院所優待', valid_to: asDay('2026-01-02') });
  await expect(add('patients.special_status', { ...status, valid_to: asDay('2026-01-01') })).rejects.toMatchObject({ constraint: 'special_status_end_after_start' });
});

test('刪掉病人：電話、號碼、過敏、身分、核對的紀錄一起刪；還有別的病歷併過來的刪不掉', async () => {
  const [one, two] = [await addPatient(), await addPatient()];
  await addNumber(one, '9100', 'chart');
  await add('patients.contact', { patient_id: one, kind: 'email', value: 'fake@example.com', seq: 1 });
  await add('patients.allergy', { patient_id: one, substance: '虛構藥' });
  await add('patients.special_status', { patient_id: one, kind: '健保身分', code: '01' });
  await add('patients.same_person_check', { patient_a: one, patient_b: two, reason: '證號相同' });
  const remove = (id: string) => saveAs(db, ACTOR, (trx) => trx.deleteFrom('patients.patient').where('id', '=', id).execute());
  await merge(two, one);
  await expect(remove(one)).rejects.toMatchObject({ code: '23503' });
  await merge(two, null);
  await remove(one);
  for (const table of ['patients.patient_number', 'patients.contact', 'patients.allergy', 'patients.special_status'] as const) {
    expect(await db.selectFrom(table).select('id').where('patient_id', '=', one).execute(), table).toEqual([]);
  }
  expect(await checks(one, two)).toEqual([]);
});

const merge = (id: string, merged_into: string | null) =>
  saveAs(db, ACTOR, async (trx) => updateRow(trx, 'patients.patient', await patient(id), { merged_into, merged_at: merged_into === null ? null : new Date() }));
const samePerson = async (id: string) => (await sql<{ id: string }>`select id from patients.same_person_ids(${id}) as id order by id`.execute(db)).rows.map((row) => row.id);
const checks = (...ids: string[]) => db.selectFrom('patients.same_person_check').select(['patient_a', 'patient_b', 'result', 'decided_by']).where('patient_a', 'in', ids).where('patient_b', 'in', ids).orderBy('patient_a').orderBy('patient_b').execute();
const people = async (count: number) => Promise.all(Array.from({ length: count }, () => addPatient())).then((ids) => ids.sort((a, b) => Number(a) - Number(b)));

test('合併與拆開：用哪一個病歷號都查得到同一個人，拆開就各自分開；其他資料都沒動', async () => {
  const [one, two, three, other] = await people(4) as [string, string, string, string];
  for (const [index, id] of [one, two, three].entries()) await addNumber(id, `920${index}`, 'chart');
  await merge(two, one);
  await merge(three, two);
  const everyone = [one, two, three];
  for (const [index] of everyone.entries()) {
    const { patient_id } = await db.selectFrom('patients.patient_number').select('patient_id').where('value', '=', `920${index}`).executeTakeFirstOrThrow();
    expect(patient_id).toBe(everyone[index]);
    expect(await samePerson(patient_id)).toEqual(everyone);
  }
  expect(await samePerson(other)).toEqual([other]);
  // 中間那一份拆開，併到它底下的跟著它。
  await merge(two, null);
  expect([await samePerson(one), await samePerson(two), await samePerson(three)]).toEqual([[one], [two, three], [two, three]]);
});

test('合併擋下：併到自己、繞成一圈（隔幾層都算）、只填對象或只填時間、併到不存在的人', async () => {
  const [one, two, three] = await people(3) as [string, string, string];
  await expect(merge(one, one)).rejects.toMatchObject({ constraint: 'patient_not_merged_into_self' });
  await merge(two, one);
  await merge(three, two);
  const cycle = { code: '23514', constraint: 'patient_merge_no_cycle' };
  await expect(merge(one, two)).rejects.toMatchObject(cycle);
  await expect(merge(one, three)).rejects.toMatchObject(cycle);
  await expect(merge(two, three)).rejects.toMatchObject(cycle);
  const [four] = await people(1) as [string];
  const together = { constraint: 'patient_merged_together' };
  await expect(saveAs(db, ACTOR, (trx) => updateRow(trx, 'patients.patient', { id: four, version: 1 }, { merged_into: one }))).rejects.toMatchObject(together);
  await expect(saveAs(db, ACTOR, (trx) => updateRow(trx, 'patients.patient', { id: four, version: 1 }, { merged_at: new Date() }))).rejects.toMatchObject(together);
  await expect(merge(four, '99999')).rejects.toMatchObject({ code: '23503' });
});

test('兩邊同時互相合併：後到的等前一個存完，擋下繞成一圈', async () => {
  const [one, two] = await people(2) as [string, string];
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let merged = () => {};
  const saved = new Promise<void>((resolve) => { merged = resolve; });
  const first = saveAs(db, ACTOR, async (trx) => {
    await updateRow(trx, 'patients.patient', { id: one, version: 1 }, { merged_into: two, merged_at: new Date() });
    merged();
    await held;
  });
  await saved;
  const second = merge(two, one).catch((error: unknown) => error);
  await expect.poll(async () => (await sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(db)).rows.length).toBe(1);
  release();
  await first;
  expect(await second).toMatchObject({ constraint: 'patient_merge_no_cycle' });
});

test('證號相同的拆開時記下「不是同一人」，之後不能又併回去；同一次交易改掉核對結果就可以', async () => {
  const [one, two, three] = await people(3) as [string, string, string];
  await addNumber(one, 'FAKE100');
  await addNumber(two, 'FAKE100', 'other');
  await merge(two, one);
  // three 併在 two 底下，證號不同，拆開時不用記。
  await addNumber(three, 'FAKE101');
  await merge(three, two);
  expect(await checks(one, two, three)).toEqual([]);
  await merge(two, null);
  expect(await checks(one, two, three)).toEqual([{ patient_a: one, patient_b: two, result: 'different', decided_by: SYSTEM_ACCOUNT_ID }]);
  const refused = { constraint: 'patient_merge_not_different' };
  for (const [from, to] of [[two, one], [one, two], [one, three]] as const) await expect(merge(from, to)).rejects.toMatchObject(refused);

  const check = await db.selectFrom('patients.same_person_check').select(['id', 'version']).where('patient_a', '=', one).executeTakeFirstOrThrow();
  await saveAs(db, ACTOR, async (trx) => {
    await updateRow(trx, 'patients.same_person_check', check, { result: 'same', decided_at: new Date(), decided_by: ACTOR.account });
    await updateRow(trx, 'patients.patient', await patient(two), { merged_into: one, merged_at: new Date() });
  });
  await merge(two, null);
  expect(await checks(one, two, three)).toEqual([{ patient_a: one, patient_b: two, result: 'different', decided_by: SYSTEM_ACCOUNT_ID }]);
});

test('拆開時看整群：和對象不同號、和同一群的另一份同號，也記下來；原本列著待核對的直接填結果', async () => {
  const [one, two, three] = await people(3) as [string, string, string];
  await addNumber(one, 'FAKE200');
  await addNumber(three, 'FAKE200');
  await add('patients.same_person_check', { patient_a: one, patient_b: three, reason: '證號相同但姓名和生日都不同' });
  await merge(two, one);
  await merge(three, two);
  await merge(three, null);
  expect(await checks(one, two, three)).toEqual([{ patient_a: one, patient_b: three, result: 'different', decided_by: SYSTEM_ACCOUNT_ID }]);
});

test('拆開中間那一份：併到它底下的，和留下的同號也要記', async () => {
  const [one, two, three] = await people(3) as [string, string, string];
  await addNumber(one, 'FAKE250');
  await addNumber(three, 'FAKE250');
  await merge(two, one);
  await merge(three, two);
  await merge(two, null);
  expect(await checks(one, two, three)).toEqual([{ patient_a: one, patient_b: three, result: 'different', decided_by: SYSTEM_ACCOUNT_ID }]);
});

test('先核對成不是同一人、再拆開：保留原本核對的時間', async () => {
  const [one, two] = await people(2) as [string, string];
  for (const id of [one, two]) await addNumber(id, 'FAKE260');
  await merge(two, one);
  const decided_at = new Date('2026-01-01T00:00:00Z');
  await add('patients.same_person_check', { patient_a: one, patient_b: two, reason: '使用者說不是', result: 'different', decided_at, decided_by: ACTOR.account });
  await merge(two, null);
  expect(await db.selectFrom('patients.same_person_check').select(['reason', 'decided_at', 'version']).where('patient_a', '=', one).execute()).toEqual([{ reason: '使用者說不是', decided_at, version: 1 }]);
});

test('在同一群裡換對象不算拆開；換到另一群的，和原本那群同號的要記', async () => {
  const [one, two, three, four] = await people(4) as [string, string, string, string];
  for (const id of [one, two, three]) await addNumber(id, 'FAKE300');
  await merge(two, one);
  await merge(three, two);
  await merge(three, one);
  expect(await checks(one, two, three, four)).toEqual([]);
  await merge(three, four);
  expect((await checks(one, two, three, four)).map(({ patient_a, patient_b }) => [patient_a, patient_b])).toEqual([[one, three], [two, three]]);
});

test.each([['chart', 'national_id'], ['national_id', 'chart']] as const)('只是病歷號和證號剛好一樣（%s、%s）不算證號相同，拆開後可以再合併', async (first, second) => {
  const [one, two] = await people(2) as [string, string];
  await addNumber(one, `FAKE400${first}`.toUpperCase(), first);
  await addNumber(two, `FAKE400${first}`.toUpperCase(), second);
  await merge(two, one);
  await merge(two, null);
  expect(await checks(one, two)).toEqual([]);
  await merge(two, one);
});

test('待核對擋下：編號大的放前面、同一對列兩次、結果與時間與帳號沒有一起填', async () => {
  const [one, two] = await people(2) as [string, string];
  const pair = { patient_a: one, patient_b: two, reason: '證號相同' };
  const smaller = { constraint: 'same_person_check_smaller_first' };
  await expect(add('patients.same_person_check', { ...pair, patient_a: two, patient_b: one })).rejects.toMatchObject(smaller);
  await expect(add('patients.same_person_check', { ...pair, patient_b: one })).rejects.toMatchObject(smaller);
  const decided = { result: 'different' as const, decided_at: new Date(), decided_by: ACTOR.account };
  for (const column of Object.keys(decided)) await expect(add('patients.same_person_check', { ...pair, ...decided, [column]: null }), column).rejects.toMatchObject({ constraint: 'same_person_check_decided_together' });
  await expect(add('patients.same_person_check', { ...pair, ...decided, result: 'maybe' as 'same' })).rejects.toMatchObject({ constraint: 'same_person_check_result_check' });
  await add('patients.same_person_check', { ...pair, ...decided });
  await expect(add('patients.same_person_check', pair)).rejects.toMatchObject({ constraint: 'same_person_check_once' });
});
