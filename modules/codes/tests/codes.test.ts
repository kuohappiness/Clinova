import { fileURLToPath } from 'node:url';
import { asDay, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import type { Insertable, Kysely } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { CodesTables } from '../src/server/tables.ts';

let database: TestDatabase;
let db: Kysely<CodesTables>;
let file_id = '';
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<CodesTables>();
  file_id = (await add('codes.file', FILE)).id;
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

type Values<Table extends keyof CodesTables> = Insertable<CodesTables[Table]>;
const add = <Table extends keyof CodesTables>(table: Table, values: Values<Table>) =>
  saveAs(db, { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' }, (trx) => trx.insertInto(table).values(values as never).returning('id').executeTakeFirstOrThrow());

const FILE = { kind: 'drug', title: '虛構藥品檔', sha256: 'a'.repeat(64), row_count: 0 } satisfies Values<'codes.file'>;

/** 四種官方代碼各一筆：期間的規矩一樣，一起測。 */
const PERIODIC = {
  'codes.diagnosis': (code: string) => ({ file_id, kind: 'icd10cm' as const, code, name_zh: '虛構診斷' }),
  'codes.nhi_item': (code: string) => ({ file_id, kind: 'drug' as const, code, name_zh: '虛構藥' }),
  'codes.institution': (code: string) => ({ file_id, code, name: '虛構院所' }),
  'codes.term': (code: string) => ({ file_id, kind: 'frequency' as const, code, name: '虛構頻率' }),
};

test.each(Object.entries(PERIODIC))('%s：同一個代碼的期間不能重疊，相接的可以；結束不能早於開始', async (name, make) => {
  const table = name as keyof typeof PERIODIC;
  const overlap = { code: '23P01', constraint: `${name.split('.')[1]}_no_overlap` };
  const period = (code: string, valid_from: string | null, valid_to: string | null) => add(table, { ...make(code), valid_from, valid_to } as never);

  await period('A1', '2020-01-01', '2020-12-31');
  for (const [from, to] of [['2020-01-01', '2020-12-31'], ['2020-12-31', '2021-01-31'], ['2019-01-01', '2020-01-01'], ['2020-06-01', '2020-06-01'], [null, null], [null, '2020-01-01'], ['2020-12-31', null]] as const) {
    await expect(period('A1', from, to), `${from}～${to}`).rejects.toMatchObject(overlap);
  }
  await period('A1', '2021-01-01', null);
  await period('A1', null, '2019-12-31');
  await expect(period('A1', '2030-01-01', '2030-01-01')).rejects.toMatchObject(overlap);
  await period('A2', '2020-01-01', '2020-12-31');

  await period('A3', '2020-01-01', '2020-01-01');
  await expect(period('A4', '2020-01-02', '2020-01-01')).rejects.toMatchObject({ code: '23514', constraint: `${name.split('.')[1]}_end_after_start` });
  await expect(add(table, { ...make('A5'), file_id: '999' } as never)).rejects.toMatchObject({ code: '23503' });
});

test('同一個代碼前後兩段不同的價格：用就診那天查得到當時的那一個', async () => {
  const drug = { ...PERIODIC['codes.nhi_item']('PRICE') };
  await add('codes.nhi_item', { ...drug, price: '5.30', valid_to: asDay('2025-03-31') });
  await add('codes.nhi_item', { ...drug, price: '4.98', valid_from: asDay('2025-04-01'), valid_to: asDay('2026-06-30') });
  await add('codes.nhi_item', { ...drug, price: null, valid_from: asDay('2026-08-01') });
  const on = async (text: string, day = asDay(text)) => (await db.selectFrom('codes.nhi_item').select('price').where('code', '=', 'PRICE')
    .where((where) => where.or([where('valid_from', 'is', null), where('valid_from', '<=', day)]))
    .where((where) => where.or([where('valid_to', 'is', null), where('valid_to', '>=', day)])).execute()).map(({ price }) => price);
  expect([await on('1999-01-01'), await on('2025-03-31'), await on('2025-04-01'), await on('2026-06-30'), await on('2026-07-15'), await on('2026-08-01')])
    .toEqual([['5.30'], ['5.30'], ['4.98'], ['4.98'], [], [null]]);
});

test('種類不同的：診斷碼與小代碼各算各的，健保項目的代碼不分種類', async () => {
  await add('codes.diagnosis', PERIODIC['codes.diagnosis']('K1'));
  await add('codes.diagnosis', { ...PERIODIC['codes.diagnosis']('K1'), kind: 'icd9cm' });
  await add('codes.term', PERIODIC['codes.term']('K1'));
  await add('codes.term', { ...PERIODIC['codes.term']('K1'), kind: 'route' });
  await add('codes.term', PERIODIC['codes.term']('k1'));
  await add('codes.nhi_item', PERIODIC['codes.nhi_item']('K1'));
  await expect(add('codes.nhi_item', { ...PERIODIC['codes.nhi_item']('K1'), kind: 'fee' })).rejects.toMatchObject({ code: '23P01' });
});

test.each(['e11', 'E11.9', 'E 11', 'E　11', 'E\t11'])('診斷碼擋下小寫、空格與小數點：%j', async (code) => {
  await expect(add('codes.diagnosis', PERIODIC['codes.diagnosis'](code))).rejects.toMatchObject({ constraint: 'diagnosis_code_format' });
});

test('健保代碼一律大寫', async () => {
  await expect(add('codes.nhi_item', PERIODIC['codes.nhi_item']('Ab1'))).rejects.toMatchObject({ constraint: 'nhi_item_code_upper' });
});

test('診斷碼與健保項目：中英文名稱至少一個', async () => {
  for (const table of ['codes.diagnosis', 'codes.nhi_item'] as const) {
    const unnamed = { ...PERIODIC[table]('N1'), name_zh: null };
    await expect(add(table, unnamed as never)).rejects.toMatchObject({ constraint: `${table.slice(6)}_named` });
    await add(table, { ...unnamed, name_en: 'Made-up' } as never);
  }
});

test('官方檔裡其他的欄位原樣留著；只收物件', async () => {
  const details = { 其他: ' 照原樣 ', 巢狀: [1, null] };
  const { id } = await add('codes.nhi_item', { ...PERIODIC['codes.nhi_item']('D1'), details });
  expect(await db.selectFrom('codes.nhi_item').select(['details', 'price']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ details, price: null });
  await expect(add('codes.nhi_item', { ...PERIODIC['codes.nhi_item']('D2'), details: '[]' as never })).rejects.toMatchObject({ constraint: 'nhi_item_details_object' });
});

test('一天幾次只有頻率才有', async () => {
  await add('codes.term', { ...PERIODIC['codes.term']('T1'), times_per_day: '0.5' });
  await expect(add('codes.term', { ...PERIODIC['codes.term']('T2'), kind: 'route', times_per_day: '1' })).rejects.toMatchObject({ constraint: 'term_times_only_for_frequency' });
});

test('匯入過的檔：同一種、指紋相同的擋下；指紋與筆數的格式', async () => {
  await expect(add('codes.file', { ...FILE, title: '換個名稱' })).rejects.toMatchObject({ constraint: 'file_once' });
  await add('codes.file', { ...FILE, kind: 'fee' });
  for (const sha256 of ['', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), `${'a'.repeat(64)}\n`]) await expect(add('codes.file', { ...FILE, sha256 })).rejects.toMatchObject({ constraint: 'file_sha256_format' });
  await expect(add('codes.file', { ...FILE, sha256: 'b'.repeat(64), row_count: -1 })).rejects.toMatchObject({ constraint: 'file_row_count_not_negative' });
});

test('自訂品項：使用中的簡稱不能重複；停用的、轉入的不檢查', async () => {
  const item = { kind: 'drug', short_code: 'abc', name: '虛構藥' } satisfies Values<'codes.local_item'>;
  const once = { constraint: 'local_item_short_code_once' };
  await add('codes.local_item', { ...item, disabled_at: new Date() });
  await add('codes.local_item', { ...item, imported: true });
  await add('codes.local_item', { ...item, imported: true });
  await add('codes.local_item', item);
  await expect(add('codes.local_item', item)).rejects.toMatchObject(once);
  await add('codes.local_item', { ...item, short_code: 'ABC' });
});

test.each<[string, Partial<Values<'codes.local_item'>>, string]>([
  ['沒有簡稱', { short_code: null }, 'local_item_short_code_required'],
  ['沒有名稱', { name: null }, 'local_item_name_required'],
  ['管制級別 0', { controlled_level: 0 }, 'local_item_controlled_level_range'],
  ['管制級別 5', { controlled_level: 5 }, 'local_item_controlled_level_range'],
  ['天數是 0', { default_days: 0 }, 'local_item_default_days_positive'],
  ['負的自費價', { self_price: '-1' }, 'amount_not_negative'],
  ['超過 8 位小數的劑量', { default_dose: '0.123456789' }, 'amount_scale'],
])('自訂品項擋下：%s', async (_name, values, constraint) => {
  await expect(add('codes.local_item', { kind: 'drug', short_code: 'bad', name: '虛構藥', ...values })).rejects.toMatchObject({ constraint });
});

test('自訂品項的邊界：管制級別 1 與 4、天數 1、免費', async () => {
  await add('codes.local_item', { kind: 'drug', short_code: 'edge-1', name: '虛構藥', controlled_level: 1, default_days: 1, self_price: '0' });
  await add('codes.local_item', { kind: 'other', short_code: 'edge-4', name: '虛構項目', controlled_level: 4 });
});

test.each<[keyof CodesTables, () => object]>([
  ['codes.file', () => ({ ...FILE, sha256: 'c'.repeat(64) })], ['codes.diagnosis', () => PERIODIC['codes.diagnosis']('Z1')], ['codes.nhi_item', () => PERIODIC['codes.nhi_item']('Z1')],
  ['codes.term', () => PERIODIC['codes.term']('Z1')], ['codes.local_item', () => ({ short_code: 'z1', name: '虛構' })],
])('沒有的種類擋下：%s', async (table, make) => {
  await expect(add(table, { ...make(), kind: 'unknown' } as never)).rejects.toMatchObject({ constraint: `${table.slice(6)}_kind_check` });
});
