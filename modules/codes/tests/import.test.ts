// 匯入官方的代碼檔（docs/tasks/code-files.md〈怎樣算做完〉）。檔案都是自編的，格式和官方的一樣。
import { fileURLToPath } from 'node:url';
import { asDay, migrate, readMigrations, openDatabase, saveAs, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import type { Insertable, Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { type CodesTables, FileProblem, importCodeFile, type ImportOptions, nhiPriceOn, type SourceName, SOURCES } from '../src/server/index.ts';

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
const TABLES = ['codes.diagnosis', 'codes.nhi_item', 'codes.institution', 'codes.file'] as const;
let database: TestDatabase;
let db: Kysely<CodesTables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<CodesTables>();
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});
beforeEach(async () => { for (const table of TABLES) await db.deleteFrom(table).execute(); });

const quote = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
const csv = (records: readonly (readonly string[])[], end = '\n') => new TextEncoder().encode(`\ufeff${records.map((record) => record.map(quote).join(',') + end).join('')}`);
type Fields = Record<string, string>;
/** 一個自編的檔：每一列只寫要測的欄位，其餘用 BASE。 */
const file = (source: SourceName, rows: Fields[], end?: string) => csv([SOURCES[source].header, ...rows.map((row) => SOURCES[source].header.map((name) => ({ ...BASE[source], ...row })[name] ?? ''))], end);
const BASE: Partial<Record<SourceName, Fields>> = {
  drug: { 藥品代號: 'XX00000001', 藥品英文名稱: 'MADE-UP TABLETS', 藥品中文名稱: '虛構錠', 支付價: '5.30', 有效起日: '1100101', 有效迄日: '9991231' },
  fee: { 診療項目代碼: '00001X', 健保支付點數: '100', 生效起日: '20210301', 生效迄日: '29101231', 中文項目名稱: '虛構診察費' },
  icd10cm: { '2023年版ICD-10-CM/PCS': 'X00.0', USE: '1', 'ICD-10-CM/PCS英文名稱': 'Made-up', 'ICD-10-CM/PCS中文名稱': '虛構診斷' },
  icd10pcs: { '2023年版ICD-10-CM/PCS': '0000000', USE: '1', 'ICD-10-CM/PCS英文名稱': 'Made-up' },
  clinic: { 醫事機構代碼: '0000000001', 醫事機構名稱: '虛構診所', 電話: '00-000', 地址: '虛構路', 特約類別: '4', 合約起日: '20200101', 終止合約或歇業日期: '29101231' },
};
const load = (source: SourceName, bytes: Uint8Array, options: Partial<ImportOptions> = {}) => importCodeFile(db, ACTOR, { source, bytes, date: asDay('2026-12-01'), minRows: 1, ...options });
const loadRows = (source: SourceName, rows: Fields[], options?: Partial<ImportOptions>) => load(source, file(source, rows), options);
/** 直接放一段，當成之前就有的。 */
const store = async (values: Partial<Insertable<CodesTables['codes.nhi_item']>>) => saveAs(db, ACTOR, async (trx) => {
  const { id } = await trx.insertInto('codes.file').values({ kind: 'legacy', title: '虛構的舊系統', file_date: asDay('2026-12-01') }).returning('id').executeTakeFirstOrThrow();
  await trx.insertInto('codes.nhi_item').values({ file_id: id, kind: 'fee', code: '00001X', name_zh: '虛構診察費', ...values }).execute();
});
const items = async () => (await db.selectFrom('codes.nhi_item').select(['code', 'valid_from', 'valid_to', 'price']).orderBy('code').orderBy('valid_from', (order) => order.asc().nullsFirst()).execute())
  .map(({ code, valid_from, valid_to, price }) => `${code} ${valid_from ?? ''}~${valid_to ?? ''} ${price ?? '-'}`);
const everything = async () => Promise.all(TABLES.map((table) => db.selectFrom(table).selectAll().orderBy('id').execute()));

test('藥品：每一欄都放對地方，其他的欄位原樣留著', async () => {
  const report = await loadRows('drug', [{ 異動: 'Y', 成分: 'MADE-UP 5 MG', 規格量: '5', 規格單位: 'MG', 單複方: '單方', 有效起日: '  900401', 有效迄日: '  920228', 藥商: '虛構, "藥商"', 劑型: '錠劑', ATC代碼: 'X00XX00', 給付規定章節: '7.1.' }]);
  expect(report).toMatchObject({ title: '健保用藥品項', rows: 1, added: 1, rejected: [] });
  const { file_id, ...row } = await db.selectFrom('codes.nhi_item').selectAll().executeTakeFirstOrThrow();
  expect(row).toMatchObject({
    kind: 'drug', code: 'XX00000001', name_zh: '虛構錠', name_en: 'MADE-UP TABLETS', price: '5.30', ingredient: 'MADE-UP 5 MG', strength: '5 MG', dosage_form: '錠劑',
    atc_code: 'X00XX00', rule_section: '7.1.', note: null, details: { 單複方: '單方', 藥商: '虛構, "藥商"' }, valid_from: '2001-04-01', valid_to: '2003-02-28', imported: false,
  });
  expect(row.details).toEqual({ 單複方: '單方', 藥商: '虛構, "藥商"' });
  expect(await db.selectFrom('codes.file').selectAll().executeTakeFirstOrThrow()).toMatchObject({ id: file_id, kind: 'drug', title: '健保用藥品項', file_date: '2026-12-01', row_count: 1 });
});

test('支付標準：名稱裡的換行換成空格，備註照原樣，很遠的日期是沒有期限', async () => {
  await loadRows('fee', [{ 中文項目名稱: ' 虛構\r\n診察費 ', 英文項目名稱: '', 備註: '1.第一點\n2.第二點 ' }]);
  expect(await db.selectFrom('codes.nhi_item').selectAll().executeTakeFirstOrThrow()).toMatchObject({ kind: 'fee', name_zh: '虛構 診察費', name_en: null, price: '100', note: '1.第一點\n2.第二點 ', valid_from: '2021-03-01', valid_to: null, details: {} });
});

test('診斷碼：去掉小數點，標出可不可以申報；CM 與 PCS 分開', async () => {
  await load('icd10cm', file('icd10cm', [{}, { '2023年版ICD-10-CM/PCS': 'X00', USE: '0', 'ICD-10-CM/PCS中文名稱': '' }], '\r\n'));
  const pcs = await loadRows('icd10pcs', [{}]);
  expect(pcs.missing).toEqual([]);
  expect(await db.selectFrom('codes.diagnosis').select(['kind', 'code', 'name_zh', 'usable', 'valid_from', 'valid_to']).orderBy('kind').orderBy('code').execute()).toEqual([
    { kind: 'icd10cm', code: 'X00', name_zh: null, usable: false, valid_from: null, valid_to: null },
    { kind: 'icd10cm', code: 'X000', name_zh: '虛構診斷', usable: true, valid_from: null, valid_to: null },
    { kind: 'icd10pcs', code: '0000000', name_zh: null, usable: true, valid_from: null, valid_to: null },
  ]);
});

test('院所：合約終止的有最後一天，終止日空白或很遠的是還有效；換了特約類別就改那一筆', async () => {
  await loadRows('clinic', [{}, { 醫事機構代碼: '0000000002', 終止合約或歇業日期: '20251231' }, { 醫事機構代碼: '0000000003', 終止合約或歇業日期: '' }]);
  const rows = () => db.selectFrom('codes.institution').select(['code', 'name', 'level', 'phone', 'address', 'valid_from', 'valid_to']).orderBy('code').execute();
  const clinic = { name: '虛構診所', level: '診所', phone: '00-000', address: '虛構路', valid_from: '2020-01-01' };
  expect(await rows()).toEqual([{ ...clinic, code: '0000000001', valid_to: null }, { ...clinic, code: '0000000002', valid_to: '2025-12-31' }, { ...clinic, code: '0000000003', valid_to: null }]);
  // 別的層級的檔不管診所少了誰。
  const hospital = await loadRows('district-hospital', [{ ...BASE.clinic, 特約類別: '3' }]);
  expect(hospital).toMatchObject({ updated: 1, missing: [] });
  expect((await rows())[0]).toMatchObject({ code: '0000000001', level: '地區醫院' });
});

test('同一個檔再匯入一次：一筆都不變；內容一樣、只是重新產生的檔也是', async () => {
  const rows = [{ 有效迄日: '1141231' }, { 有效起日: '1150101', 支付價: '4.98' }, { 藥品代號: 'XX00000002', 藥商: '虛構藥商', 規格量: '5' }];
  expect(await loadRows('drug', rows)).toMatchObject({ rows: 3, added: 3 });
  const before = await everything();
  expect(await loadRows('drug', rows)).toMatchObject({ rows: 3, added: 0, unchanged: 3, updated: 0, rejected: [], ended: [], corrected: [], missing: [] });
  expect(await everything()).toEqual(before);

  const again = await loadRows('drug', rows.toReversed().map((row) => ({ ...row, 異動: 'Y', 支付價: row.支付價 ?? '05.3' })), { date: asDay('2026-12-02') });
  expect(again).toMatchObject({ unchanged: 3, updated: 0 });
  expect((await everything()).slice(0, 3)).toEqual(before.slice(0, 3));
});

test('價格變了，檔裡只剩新的那一段：舊的留著原本的價格、補上最後一天；變動前後各一天查得到各自的', async () => {
  await loadRows('fee', [{}]);
  const report = await loadRows('fee', [{ 生效起日: '20270101', 健保支付點數: '120' }], { date: asDay('2026-12-02') });
  expect(report).toMatchObject({ added: 1, updated: 0, missing: [], ended: ['00001X 2021-03-01～還有效：最後一天補成 2026-12-31'] });
  expect(await items()).toEqual(['00001X 2021-03-01~2026-12-31 100', '00001X 2027-01-01~ 120']);
  expect([await nhiPriceOn(db, '00001X', asDay('2026-12-31')), await nhiPriceOn(db, '00001X', asDay('2027-01-01'))]).toEqual([{ found: 'active', price: '100' }, { found: 'active', price: '120' }]);
});

test('檔裡兩段都有：舊的照官方寫的最後一天', async () => {
  await loadRows('fee', [{}]);
  const report = await loadRows('fee', [{ 生效迄日: '20261130' }, { 生效起日: '20270101', 健保支付點數: '120' }]);
  expect(report).toMatchObject({ added: 1, updated: 1, corrected: [], ended: ['00001X 2021-03-01～還有效：最後一天改成 2026-11-30'] });
  expect(await items()).toEqual(['00001X 2021-03-01~2026-11-30 100', '00001X 2027-01-01~ 120']);
});

test('檔裡已經沒有更早的那一段：不動它', async () => {
  await loadRows('fee', [{ 生效迄日: '20261231' }, { 生效起日: '20270101', 健保支付點數: '120' }]);
  expect(await loadRows('fee', [{ 生效起日: '20270101', 健保支付點數: '120' }], { date: asDay('2027-01-01') })).toMatchObject({ unchanged: 1, updated: 0, ended: [], missing: [] });
  expect(await items()).toEqual(['00001X 2021-03-01~2026-12-31 100', '00001X 2027-01-01~ 120']);
});

test('一次多了好幾段：舊的在第一段的前一天結束', async () => {
  await loadRows('fee', [{}]);
  await loadRows('fee', [{ 生效起日: '20250101', 生效迄日: '20251231', 健保支付點數: '110' }, { 生效起日: '20260101', 健保支付點數: '120' }], { date: asDay('2026-12-02') });
  expect(await items()).toEqual(['00001X 2021-03-01~2024-12-31 100', '00001X 2025-01-01~2025-12-31 110', '00001X 2026-01-01~ 120']);
});

test('檔裡同時有更早和更晚的：舊的只在更晚那一段的前一天結束', async () => {
  await loadRows('fee', [{}]);
  await loadRows('fee', [{ 生效起日: '20200101', 生效迄日: '20201231', 健保支付點數: '90' }, { 生效起日: '20220101', 健保支付點數: '120' }]);
  expect(await items()).toEqual(['00001X 2020-01-01~2020-12-31 90', '00001X 2021-03-01~2021-12-31 100', '00001X 2022-01-01~ 120']);
});

test('起日相同、價格或迄日不同：官方更正，改那一段並列出來', async () => {
  await loadRows('fee', [{ 生效迄日: '20261231' }]);
  const report = await loadRows('fee', [{ 健保支付點數: '', 生效迄日: '20270131' }]);
  expect(report).toMatchObject({ added: 0, updated: 1, ended: [], corrected: ['00001X 2021-03-01～2027-01-31：價格 100 改成 沒寫', '00001X 2021-03-01～2026-12-31：最後一天改成 2027-01-31'] });
  expect(await items()).toEqual(['00001X 2021-03-01~2027-01-31 -']);
  const [file_id] = (await db.selectFrom('codes.file').select('id').orderBy('id', 'desc').execute()).map(({ id }) => id);
  expect(await db.selectFrom('codes.nhi_item').select(['file_id', 'version']).execute()).toEqual([{ file_id, version: 2 }]);
});

test('只改了名稱：算更新，不算更正', async () => {
  await loadRows('fee', [{}]);
  expect(await loadRows('fee', [{ 中文項目名稱: '虛構診察費（修）' }])).toMatchObject({ updated: 1, corrected: [], ended: [] });
});

test.each<[string, Fields[], string[], string]>([
  ['接著的', [{ 生效起日: '20200101', 生效迄日: '20201231', 健保支付點數: '90' }], ['00001X 2020-01-01~2020-12-31 90', '00001X 2021-01-01~ 100'], '2021-01-01'],
  ['好幾段，看最晚的那一段', [{ 生效起日: '20190101', 生效迄日: '20191231', 健保支付點數: '80' }, { 生效起日: '20200101', 生效迄日: '20201231', 健保支付點數: '90' }], ['00001X 2019-01-01~2019-12-31 80', '00001X 2020-01-01~2020-12-31 90', '00001X 2021-01-01~ 100'], '2021-01-01'],
  ['連現在的也在檔裡', [{ 生效起日: '20200101', 生效迄日: '20201231', 健保支付點數: '90' }, { 生效起日: '20210101' }], ['00001X 2020-01-01~2020-12-31 90', '00001X 2021-01-01~ 100'], '2021-01-01'],
])('沒有起日的那一段，補更早的價格時填上起日並列出來：%s', async (_name, rows, expected, start) => {
  await store({ price: '100' });
  expect((await loadRows('fee', rows)).started).toEqual([`00001X 不知道～還有效：起日填成 ${start}`]);
  expect(await items()).toEqual(expected);
});

test('沒有起日的那一段，檔裡是更晚的價格：補最後一天，不填起日', async () => {
  await store({ price: '90' });
  expect(await loadRows('fee', [{}])).toMatchObject({ started: [], ended: ['00001X 不知道～還有效：最後一天補成 2021-02-28'] });
  expect(await items()).toEqual(['00001X ~2021-02-28 90', '00001X 2021-03-01~ 100']);
});

test('沒有起日的那一段已經結束，檔裡的都更晚：不填起日', async () => {
  await store({ price: '80', valid_to: asDay('2020-12-31') });
  expect(await loadRows('fee', [{ 生效起日: '20210101', 生效迄日: '20211231', 健保支付點數: '90' }, { 生效起日: '20220101' }])).toMatchObject({ added: 2, started: [], ended: [] });
  expect(await items()).toEqual(['00001X ~2020-12-31 80', '00001X 2021-01-01~2021-12-31 90', '00001X 2022-01-01~ 100']);
});

test('官方也沒寫起日：和沒有起日的那一段是同一段', async () => {
  await store({ price: '90' });
  expect(await loadRows('fee', [{ 生效起日: '', 生效迄日: '20201231', 健保支付點數: '90' }, { 生效起日: '20210101' }])).toMatchObject({ added: 1, updated: 1, started: [] });
  expect(await items()).toEqual(['00001X ~2020-12-31 90', '00001X 2021-01-01~ 100']);
});

test('只差結尾的 0、沒寫和 0 元：是不同的價格', async () => {
  await loadRows('fee', [{ 健保支付點數: '100' }, { 診療項目代碼: '00002X', 健保支付點數: '0' }]);
  expect(await loadRows('fee', [{ 健保支付點數: '10' }, { 診療項目代碼: '00002X', 健保支付點數: '' }])).toMatchObject({ updated: 2, unchanged: 0 });
  expect(await items()).toEqual(['00001X 2021-03-01~ 10', '00002X 2021-03-01~ -']);
});

test('只有一天有效的收得進來；前一段的最後一天和後一段的第一天是同一天，算重疊', async () => {
  expect(await loadRows('fee', [{ 生效迄日: '20210301' }, { 生效起日: '20210302' }])).toMatchObject({ added: 2, rejected: [] });
  expect(await loadRows('fee', [{ 生效迄日: '20210302' }, { 生效起日: '20210302' }, { 診療項目代碼: '00002X' }])).toMatchObject({ added: 1, rejected: [expect.stringContaining('重疊'), expect.stringContaining('重疊')] });
});

test.each<[string, Fields[], string[], Partial<Record<'missing' | 'unconfirmed', string[]>>, string]>([
  ['取消了，原本的還沒過期', [{ 生效迄日: '20261231' }], ['00001X 2021-03-01~2026-12-31 100', '00001X 2027-01-01~ 120'], { missing: ['00001X 2027-01-01～還有效'] }, '2026-12-20'],
  ['延後了，原本的已經過期、不在檔裡', [{ 生效起日: '20270201', 健保支付點數: '120' }], ['00001X 2021-03-01~2026-12-31 100', '00001X 2027-01-01~2027-01-31 120', '00001X 2027-02-01~ 120'], { unconfirmed: ['00001X 2027-01-01～還有效：最後一天補成 2027-01-31'] }, '2027-02-05'],
])('支付標準公告過、還沒生效的下一段：%s：另外列出來請人核對', async (_name, rows, expected, lists, date) => {
  await loadRows('fee', [{ 生效迄日: '20261231' }, { 生效起日: '20270101', 健保支付點數: '120' }]);
  expect(await loadRows('fee', rows, { date: asDay(date) })).toMatchObject({ ended: [], missing: [], unconfirmed: [], ...lists });
  expect(await items()).toEqual(expected);
});

test.each<[string, [string, Fields[]][], Partial<Record<'missing' | 'unconfirmed', string[]>>]>([
  ['延後，中間每次都匯入', [['2027-01-15', [{ 生效迄日: '20270131' }, { 生效起日: '20270201', 健保支付點數: '120' }]], ['2027-02-01', [{ 生效起日: '20270201', 健保支付點數: '120' }]]], { unconfirmed: ['00001X 2027-01-01～還有效：最後一天補成 2027-01-31'] }],
  ['取消，過一陣子又公告', [['2027-01-15', [{}]], ['2027-03-01', [{ 生效迄日: '20270331' }, { 生效起日: '20270401', 健保支付點數: '130' }]], ['2027-04-01', [{ 生效起日: '20270401', 健保支付點數: '130' }]]], { unconfirmed: ['00001X 2027-01-01～還有效：最後一天補成 2027-03-31'] }],
])('支付標準公告過、還沒生效的下一段：%s：生效之後沒看到過，到最後都提醒', async (_name, later, lists) => {
  await loadRows('fee', [{ 生效迄日: '20261231' }, { 生效起日: '20270101', 健保支付點數: '120' }]);
  const reports = [];
  for (const [date, rows] of later) reports.push(await loadRows('fee', [...rows, { 診療項目代碼: '00002X' }], { date: asDay(date) }));
  for (const report of reports.slice(0, -1)) expect(report.rejected).not.toEqual([]);
  expect(reports.at(-1)).toMatchObject({ rejected: [], ended: [], ...lists });
});

test('公告的下一段真的生效了：之後換價是一般的補最後一天；確認過一次就不再改', async () => {
  const next = { 生效起日: '20270101', 健保支付點數: '120' };
  await loadRows('fee', [{ 生效迄日: '20261231' }, next]);
  const versions = async () => (await db.selectFrom('codes.nhi_item').select('version').where('code', '=', '00001X').orderBy('valid_from').execute()).map(({ version }) => version);
  expect(await loadRows('fee', [{ 生效迄日: '20261231' }, next], { date: asDay('2026-12-31') })).toMatchObject({ unchanged: 2 });
  expect(await versions()).toEqual([1, 1]);
  for (const date of ['2027-01-01', '2027-01-02']) {
    expect(await loadRows('fee', [next], { date: asDay(date) })).toMatchObject({ unchanged: 1, updated: 0 });
    expect(await versions()).toEqual([1, 2]);
  }
  expect(await loadRows('fee', [{ 生效起日: '20270301', 健保支付點數: '130' }], { date: asDay('2027-03-01') })).toMatchObject({ unconfirmed: [], ended: ['00001X 2027-01-01～還有效：最後一天補成 2027-02-28'] });
});

test('生效當天的檔就算看到過', async () => {
  await loadRows('fee', [{ 生效起日: '20261201' }]);
  expect(await loadRows('fee', [{ 生效起日: '20270101', 健保支付點數: '120' }], { date: asDay('2027-01-01') })).toMatchObject({ unconfirmed: [], ended: [expect.stringContaining('00001X')] });
});

test('從舊系統補的，官方的檔有一模一樣的一段：之後當成官方的', async () => {
  await store({ price: '120', valid_from: asDay('2027-01-01') });
  expect(await loadRows('fee', [{ 生效起日: '20270101', 健保支付點數: '120' }])).toMatchObject({ unchanged: 1, updated: 0 });
  expect(await loadRows('fee', [{ 生效起日: '20270201', 健保支付點數: '120' }], { date: asDay('2027-02-01') })).toMatchObject({ ended: [], unconfirmed: [expect.stringContaining('00001X')] });
});

test('藥品的檔含以前的每一段：匯入過的一段不見了，就是官方改了，不自己接', async () => {
  await loadRows('drug', [{ 有效迄日: '1151231' }, { 有效起日: '1160101', 支付價: '4.98' }, { 藥品代號: 'XX00000002' }]);
  const before = await items();
  const report = await loadRows('drug', [{ 有效迄日: '1160131' }, { 有效起日: '1160201', 支付價: '4.98' }, { 藥品代號: 'XX00000002', 有效起日: '1100301' }], { date: asDay('2026-12-02') });
  expect(report).toMatchObject({ added: 0, updated: 0, ended: [], unconfirmed: [], rejected: [
    expect.stringContaining('第 2 列：XX00000001 匯入過的 2027-01-01～還有效 不在檔裡了'), expect.stringContaining('第 3 列：XX00000001'), expect.stringContaining('第 4 列：XX00000002 匯入過的 2021-01-01～還有效 不在檔裡了'),
  ] });
  expect(await items()).toEqual(before);
});

test('從舊系統補的那一段本來就不在藥品的檔裡：照樣接', async () => {
  await loadRows('drug', [{ 藥品代號: 'XX00000002' }], { date: asDay('2018-12-01') });
  await store({ kind: 'drug', code: 'XX00000001', price: '6', valid_from: asDay('2019-01-01') });
  expect(await loadRows('drug', [{}, { 藥品代號: 'XX00000002' }])).toMatchObject({ added: 1, rejected: [], unconfirmed: [], ended: ['XX00000001 2019-01-01～還有效：最後一天補成 2020-12-31'] });
});

test('消失的代碼不刪：還有效的列出來，已經結束的不列', async () => {
  await loadRows('drug', [{}, { 藥品代號: 'XX00000002' }, { 藥品代號: 'XX00000003', 有效迄日: '1101231' }, { 藥品代號: 'XX00000004', 有效迄日: '1151201' }]);
  await store({ price: '100' });
  expect(await loadRows('drug', [{}])).toMatchObject({ unchanged: 1, missing: ['XX00000002 2021-01-01～還有效', 'XX00000004 2021-01-01～2026-12-01'] });
  expect(await items()).toHaveLength(5);
});

test('查得出來：沒有這個代碼、那天沒有效、官方沒寫價格、0 元', async () => {
  await loadRows('drug', [{ 有效迄日: '1100131' }, { 有效起日: '1100301', 有效迄日: '1100331', 支付價: '-' }, { 有效起日: '1100401', 支付價: '0.00' }]);
  const on = (code: string, day: string) => nhiPriceOn(db, code, asDay(day));
  expect([await on('XX00000009', '2021-01-01'), await on('XX00000001', '2020-12-31'), await on('XX00000001', '2021-02-15'), await on('XX00000001', '2021-03-31'), await on('XX00000001', '2021-04-01')])
    .toEqual([{ found: 'unknown' }, { found: 'inactive' }, { found: 'inactive' }, { found: 'active', price: null }, { found: 'active', price: '0.00' }]);
});

test.each<[string, SourceName, Fields, string]>([
  ['起日看不懂', 'drug', { 有效起日: '110-1-1' }, '有效起日看不懂：110-1-1'],
  ['沒有那一天', 'fee', { 生效起日: '20230229' }, '生效起日看不懂：20230229'],
  ['日期太早', 'fee', { 生效起日: '17000101' }, '生效起日太早或太晚：17000101'],
  ['起日是沒有期限的日期', 'fee', { 生效起日: '29101231' }, '起日太晚：2910-12-31'],
  ['迄日早於起日', 'fee', { 生效迄日: '20210228' }, '迄日早於起日：2021-03-01～2021-02-28'],
  ['價格不是數字', 'fee', { 健保支付點數: '1,000' }, '價格看不懂：1,000'],
  ['價格是「-」，只有藥品才這樣寫', 'fee', { 健保支付點數: '-' }, '價格看不懂：-'],
  ['價格是負的', 'fee', { 健保支付點數: '-1' }, '價格看不懂：-1'],
  ['代碼有小寫', 'fee', { 診療項目代碼: '00009x' }, '代碼的寫法不對：00009x'],
  ['代碼空白', 'fee', { 診療項目代碼: '' }, '代碼的寫法不對：空白'],
  ['藥品代碼少一碼', 'drug', { 藥品代號: 'XX0000002' }, '代碼的寫法不對：XX0000002'],
  ['中英文名稱都空白', 'fee', { 中文項目名稱: ' ', 英文項目名稱: '' }, '中英文名稱都空白'],
  ['診斷碼沒有小數點', 'icd10cm', { '2023年版ICD-10-CM/PCS': 'X0000' }, '代碼的寫法不對：X0000'],
  ['能不能申報看不懂', 'icd10cm', { USE: '' }, 'USE 不是 0 或 1：空白'],
  ['院所沒有名稱', 'clinic', { 醫事機構名稱: '' }, '名稱空白'],
  ['別的層級的院所', 'clinic', { 特約類別: '5' }, '特約類別不是診所：5'],
])('不收的那一列寫出原因，其他列照收：%s', async (_name, source, bad, reason) => {
  const good: Partial<Record<SourceName, Fields>> = { drug: { 藥品代號: 'XX00000002' }, fee: { 診療項目代碼: '00002X' }, icd10cm: { '2023年版ICD-10-CM/PCS': 'X00.1' }, clinic: { 醫事機構代碼: '0000000002' } };
  expect(await loadRows(source, [good[source]!, bad])).toMatchObject({ rows: 2, added: 1, rejected: [`第 3 列：${reason}`] });
});

test('同一個代碼有一列看不懂：其他列也不收，資料庫裡的不動、也不算消失', async () => {
  await loadRows('fee', [{}, { 診療項目代碼: '00002X' }]);
  const report = await loadRows('fee', [{ 生效迄日: '壞掉' }, { 生效起日: '20270101' }, { 診療項目代碼: '00002X' }]);
  expect(report).toMatchObject({ rows: 3, unchanged: 1, missing: [], rejected: ['第 2 列：生效迄日看不懂：壞掉', '第 3 列：00001X 同一個代碼的第 2 列有問題'] });
  expect(await items()).toEqual(['00001X 2021-03-01~ 100', '00002X 2021-03-01~ 100']);

  // 壞的是代碼自己：多了空白、寫成小寫，也算同一個代碼。
  for (const code of ['00001X ', '00001x']) {
    const typo = await loadRows('fee', [{ 診療項目代碼: code, 生效迄日: '20261130' }, { 生效起日: '20270101', 健保支付點數: '120' }, { 診療項目代碼: '00002X' }]);
    expect(typo).toMatchObject({ added: 0, unchanged: 1, ended: [], rejected: [expect.anything(), '第 3 列：00001X 同一個代碼的第 2 列有問題'] });
  }

  const cm = { '2023年版ICD-10-CM/PCS': 'X00.1' };
  await loadRows('icd10cm', [{}, cm]);
  expect(await loadRows('icd10cm', [{ USE: '' }, cm])).toMatchObject({ unchanged: 1, missing: [], rejected: [expect.stringContaining('USE')] });
});

test('檔裡的期間重疊：不自己挑，那個代碼都不收', async () => {
  const report = await loadRows('fee', [{}, { 健保支付點數: '120' }, { 診療項目代碼: '00002X' }]);
  expect(report).toMatchObject({ rows: 3, added: 1, rejected: ['第 2 列：00001X 的期間在檔裡重疊：第 2、3 列', '第 3 列：00001X 的期間在檔裡重疊：第 2、3 列'] });
});

test.each<[string, Fields[], Fields[]]>([
  ['公告過的下一段撤回，原本的又沒有期限了', [{ 生效迄日: '20261231' }, { 生效起日: '20270101', 健保支付點數: '120' }], [{}]],
  ['起日改早了', [{}], [{ 生效起日: '20200101' }]],
  ['中間插進一段，後面接不起來', [{}], [{ 生效起日: '20250101', 生效迄日: '20251231' }]],
])('和資料庫裡的接不起來：不動，列出來由人決定：%s', async (_name, first, second) => {
  await loadRows('fee', first);
  const before = await items();
  const report = await loadRows('fee', [...second, { 診療項目代碼: '00002X' }], { date: asDay('2026-12-02') });
  expect(report.rejected).toEqual([expect.stringMatching(/^第 2 列：00001X 和資料庫裡的期間重疊/)]);
  expect(report).toMatchObject({ added: 1, updated: 0, ended: [] });
  expect(await items()).toEqual([...before, '00002X 2021-03-01~ 100']);
});

test('代碼已經是別種項目：不收', async () => {
  await store({ kind: 'material' });
  expect(await loadRows('fee', [{}, { 診療項目代碼: '00002X' }])).toMatchObject({ added: 1, rejected: ['第 2 列：00001X 已經是別種項目的代碼'] });
});

const good = file('fee', [{ 備註: '有, 逗號' }, { 診療項目代碼: '00002X' }]);
const text = new TextDecoder().decode(good);
const encode = (value: string) => new TextEncoder().encode(value);
test.each<[string, Uint8Array, string]>([
  ['剩一半，斷在欄位中間', good.slice(0, -2), '不完整'],
  ['剩一半，斷在引號裡', encode(text.slice(0, text.indexOf('有, ') + 2)), '引號沒有結束'],
  ['剩一半，斷在逗號後面', encode(text.slice(0, text.lastIndexOf(',') + 1)), '不完整'],
  ['剩一半，斷在一個字中間', good.slice(0, good.lastIndexOf(0xe8) + 1), 'UTF-8'],
  ['最後少了換行', good.slice(0, -1), '不完整'],
  ['欄位改名', encode(text.replace('健保支付點數', '支付點數')), '標題'],
  ['少一欄', encode(text.replace(',備註\n', '\n')), '標題'],
  ['拿錯檔', file('drug', [{}]), '標題'],
  ['空的檔', new Uint8Array(), '標題'],
  ['只有標題', csv([SOURCES.fee.header]), '至少要有 1 列'],
  ['編碼是 Big5', Uint8Array.from([0xb6, 0x45, 0xc0, 0xf8, 0x0a]), 'UTF-8'],
  ['有一列欄數不對', encode(`${text}00003X,1\n`), '第 4 列有 2 欄，應該是 7 欄'],
  ['引號後面還有字', encode(`${text}"00003X"x,1\n`), '第 4 列的引號或換行位置不對'],
  ['引號在中間', encode(`${text}00"003X,1\n`), '第 4 列的引號位置不對'],
  ['一列都收不進來', file('fee', [{ 生效起日: '110/03/01' }]), '沒有一列收得進來'],
])('整批不匯入，原本的資料不動：%s', async (_name, bytes, message) => {
  await loadRows('fee', [{ 健保支付點數: '90' }]);
  const before = await everything();
  await expect(load('fee', bytes)).rejects.toThrow(expect.objectContaining({ name: 'FileProblem', message: expect.stringContaining(message) }));
  expect(await everything()).toEqual(before);
});

test('列數比上次少一成以上就擋下；第一次和平常的列數比', async () => {
  const rows = (count: number) => Array.from({ length: count }, (_, at) => ({ 診療項目代碼: `${String(at).padStart(5, '0')}X` }));
  await expect(importCodeFile(db, ACTOR, { source: 'fee', bytes: file('fee', rows(20)), date: asDay('2026-12-01') })).rejects.toThrow('只有 20 列，至少要有 5670 列');
  await loadRows('fee', rows(20));
  const next = (count: number) => importCodeFile(db, ACTOR, { source: 'fee', bytes: file('fee', rows(count)), date: asDay('2026-12-02') });
  await expect(next(17)).rejects.toThrow(FileProblem);
  expect(await next(18)).toMatchObject({ unchanged: 18, missing: [expect.anything(), expect.anything()] });
});

test('比已經匯入的舊的檔不收，新的價格才不會被改回去；別種檔的日期不影響', async () => {
  const old = file('fee', [{}]);
  await load('fee', old);
  await loadRows('fee', [{ 健保支付點數: '120' }], { date: asDay('2026-12-03') });
  await expect(load('fee', old)).rejects.toThrow('比已經匯入的（2026-12-03）舊');
  await loadRows('drug', [{}]);
  // 官方真的改回去：同樣的內容、新的日期，照收；之後更舊的一樣擋下。
  expect(await load('fee', old, { date: asDay('2026-12-04') })).toMatchObject({ updated: 1 });
  await expect(loadRows('fee', [{ 健保支付點數: '130' }], { date: asDay('2026-12-03') })).rejects.toThrow('比已經匯入的（2026-12-04）舊');
});

test('寫到一半失敗：全部退回', async () => {
  await loadRows('fee', [{}]);
  const before = await everything();
  // 資料庫不收 \0：前面的修改已經送出去了，要一起退回。
  await expect(loadRows('fee', [{ 健保支付點數: '120' }, { 診療項目代碼: '00002X', 備註: 'x\0' }])).rejects.toThrow();
  expect(await everything()).toEqual(before);
});

test('兩邊同時匯入同一個檔：只加一次', async () => {
  const bytes = file('fee', [{}, { 診療項目代碼: '00002X' }]);
  const reports = await Promise.all([load('fee', bytes), load('fee', bytes)]);
  expect(reports.map(({ added, unchanged }) => [added, unchanged]).sort()).toEqual([[0, 2], [2, 0]]);
});

test('一次放不下的筆數分批存', async () => {
  const rows = Array.from({ length: 4_001 }, (_, at) => ({ 藥品代號: `XX${String(at).padStart(8, '0')}` }));
  expect(await loadRows('drug', rows)).toMatchObject({ added: 4_001 });
  expect((await db.selectFrom('codes.nhi_item').select((e) => e.fn.countAll<string>().as('count')).executeTakeFirstOrThrow()).count).toBe('4001');
});

/** 隨機的官方歷史，每個月匯入一次，再逐日對照。次數與種子固定，失敗時重跑得出來。 */
test.each(['fee', 'drug'] as const)('隨機換價、更正、終止、取消、延後：每一段都和官方一樣，不然就是列出來請人看的（%s）', async (source) => {
  let state = 20261227;
  const random = (below: number) => { state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0; return Math.floor((state / 2 ** 32) * below); };
  const day = (month: number, date: number) => asDay(new Date(Date.UTC(2020, month, date)).toISOString().slice(0, 10));
  const official = (value: string | null) => (source === 'fee' ? (value ?? '2910-12-31').replaceAll('-', '') : value ? `${Number(value.slice(0, 4)) - 1911}${value.slice(5).replace('-', '')}` : '9991231');
  interface Period { from: string; to: string | null; price: string }
  const truth = new Map(Array.from({ length: 150 }, (_, at) => [`XX${String(at).padStart(8, '0')}`, [{ from: day(0, 1), to: null, price: '100' }] as Period[]]));
  const changed = new Set<string>();
  const flagged = new Set<string>();

  for (let month = 1; month <= 12; month += 1) {
    const today = day(month, 1);
    for (const [code, periods] of truth) {
      const last = periods.at(-1)!;
      const event = random(10);
      if (event < 2 && last.from <= today && !last.to) {
        // 一兩個月前就公告的換價，有時中間隔一段。
        const start = month + 1 + random(2);
        last.to = day(start, random(4) ? 0 : -5);
        periods.push({ from: day(start, 1), to: null, price: String(random(500)) });
      } else if (event === 2 && (source === 'drug' || !last.to || last.to >= today)) last.price = String(random(500));
      else if (event === 3 && last.from <= today && !last.to) last.to = day(month + 2, 0);
      else if (event === 4 && last.from > today) {
        periods.pop();
        periods.at(-1)!.to = null;
        changed.add(code);
      } else if (event === 5 && last.from > today) {
        last.from = day(month + 3, 1);
        periods.at(-2)!.to = day(month + 3, 0);
        changed.add(code);
      }
    }
    const rows = [...truth].flatMap(([code, periods]) => periods.filter(({ to }) => source === 'drug' || !to || to >= today).map(({ from, to, price }) => (source === 'fee'
      ? { 診療項目代碼: code, 生效起日: official(from), 生效迄日: official(to), 健保支付點數: price }
      : { 藥品代號: code, 有效起日: official(from), 有效迄日: official(to), 支付價: price })));
    const report = await loadRows(source, rows, { date: today });
    expect(report.added + report.unchanged + report.updated + report.rejected.length).toBe(report.rows);
    for (const problem of [...report.rejected, ...report.unconfirmed, ...report.missing]) flagged.add(/XX\d{8}/.exec(problem)![0]);

    const stored = Map.groupBy(await db.selectFrom('codes.nhi_item').select(['code', 'valid_from', 'valid_to', 'price']).orderBy('valid_from').execute(), ({ code }) => code);
    for (const [code, periods] of truth) {
      if (flagged.has(code)) continue;
      expect(stored.get(code)!.map(({ valid_from, valid_to, price }) => ({ from: valid_from, to: valid_to, price })), code).toEqual(periods);
    }
  }
  // 只有改期、取消過的才需要人看；正常換價不會列進來。
  expect([...flagged].filter((code) => !changed.has(code))).toEqual([]);
  expect(changed.size).toBeGreaterThan(5);
  if (source === 'drug') expect(flagged.size).toBe(changed.size);
});
