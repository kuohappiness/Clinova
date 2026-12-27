import { fileURLToPath } from 'node:url';
import { migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID, updateRow } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import type { Insertable, Kysely } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { checkCounts, type ImportsTables } from '../src/server/index.ts';

const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
let database: TestDatabase;
let db: Kysely<ImportsTables>;
let last_run_id = '';
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<ImportsTables>();
  last_run_id = (await add('imports.run', { source: 'fake' })).id;
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

type Values<Table extends keyof ImportsTables> = Insertable<ImportsTables[Table]>;
const add = <Table extends keyof ImportsTables>(table: Table, values: Values<Table>) =>
  saveAs(db, ACTOR, (trx) => trx.insertInto(table).values(values as never).returning('id').executeTakeFirstOrThrow());
let key = 0;
const addRow = (values: Partial<Values<'imports.source_row'>> = {}) =>
  add('imports.source_row', { source: 'fake', source_table: '舊病人', source_key: String(++key), raw: { 姓名: '虛構甲' }, state: 'linked', last_run_id, ...values });
const addLink = (source_row_id: string, values: Partial<Values<'imports.link'>> = {}) =>
  add('imports.link', { source_row_id, target_table: 'patients.patient', target_id: '1', origin: 'created', ...values });

test('來源的編號分大小寫、空白也算：a1、A1、a1 後面有空白是三列；同一列不能記兩次', async () => {
  const keys = ['a1', 'A1', 'a1 '];
  for (const source_key of keys) await addRow({ source_table: '大小寫', source_key });
  for (const source_key of keys) await expect(addRow({ source_table: '大小寫', source_key })).rejects.toMatchObject({ constraint: 'source_row_once' });
  await addRow({ source: 'other', source_table: '大小寫', source_key: 'a1' });
  await addRow({ source_table: '另一張', source_key: 'a1' });
});

test.each<[string, Partial<Values<'imports.source_row'>>, string]>([
  ['沒有的狀態', { state: 'lost' as 'later', reason: '虛構' }, 'source_row_state_check'],
  ['待處理沒寫原因', { state: 'pending' }, 'source_row_reason_required'],
  ['等之後的階段沒寫原因', { state: 'later' }, 'source_row_reason_required'],
  ['不轉沒寫原因', { state: 'skipped' }, 'source_row_reason_required'],
  ['沒有編號', { source_key: '' }, 'source_row_key_not_empty'],
  ['原始內容不是整列', { raw: '[]' as never }, 'source_row_raw_object'],
  ['沒轉完的欄位是空的', { unresolved: {} }, 'source_row_unresolved_valid'],
  ['沒轉完的欄位不是一欄一項', { unresolved: '["備用欄"]' as never }, 'source_row_unresolved_valid'],
  ['沒轉完的欄位沒寫原因', { unresolved: { 甲欄: '沒有地方放', 乙欄: ' ' } }, 'source_row_unresolved_valid'],
  ['沒轉完的原因不是文字', { unresolved: { 備用欄: 1 } }, 'source_row_unresolved_valid'],
  ['沒有這一輪', { last_run_id: '999' }, 'source_row_last_run_id_fkey'],
])('來源的資料擋下：%s', async (_name, values, constraint) => {
  await expect(addRow(values)).rejects.toMatchObject({ constraint });
});

test('對不到病人的整列待處理，原本的內容查得到，包括存不進資料庫的字元改寫成的位元組', async () => {
  const raw = { 病歷號: '99999', 日期: '112.03.04', 備註: { hex: 'fa40fe00' }, 尾巴: ' 照原樣 ' };
  const { id } = await addRow({ state: 'pending', reason: '對不到病人', raw });
  expect(await db.selectFrom('imports.source_row').select(['raw', 'state', 'reason']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ raw, state: 'pending', reason: '對不到病人' });
});

test('一列來源拆成好幾筆：同一部分只能對到一筆，重轉不會變兩份；更新的是原本那一筆', async () => {
  const { id } = await addRow();
  const links = [{}, { target_table: 'patients.contact' }, { target_table: 'patients.patient_number', part: '病歷號' }, { target_table: 'patients.patient_number', part: '證號' }];
  for (const link of links) await addLink(id, link);
  for (const link of links) await expect(addLink(id, { ...link, target_id: '2' })).rejects.toMatchObject({ constraint: 'link_part_once' });
  const mine = () => db.selectFrom('imports.link').select(['id', 'version', 'target_id', 'base', 'state']).where('source_row_id', '=', id).orderBy('id').execute();
  expect((await mine()).map(({ state, base }) => ({ state, base }))).toEqual(Array(4).fill({ state: 'ok', base: null }));
  const [first] = await mine();
  await saveAs(db, ACTOR, (trx) => updateRow(trx, 'imports.link', first!, { base: { name: '虛構甲' }, state: 'deleted_here' }));
  expect(await mine()).toHaveLength(4);
  // 那一筆不見了，編號還留著。
  expect((await mine())[0]).toMatchObject({ target_id: '1', state: 'deleted_here', base: { name: '虛構甲' } });
});

test.each<[string, Partial<Values<'imports.link'>>, string]>([
  ['沒有的狀態', { state: 'gone' as 'ok' }, 'link_state_check'],
  ['沒有的來源方式', { origin: 'guessed' as 'paired' }, 'link_origin_check'],
  ['表名沒有寫是哪個模組', { target_table: 'patient' }, 'link_target_table_format'],
  ['表名後面多了東西', { target_table: 'patients.patient\n' }, 'link_target_table_format'],
  ['哪一部分只有空白', { part: ' ' }, 'link_part_format'],
  ['內容不是一欄一項', { base: '[]' as never }, 'link_base_object'],
  ['沒有這一列來源', { source_row_id: '999' }, 'link_source_row_id_fkey'],
])('對照擋下：%s', async (_name, values, constraint) => {
  const { id } = await addRow();
  await expect(addLink(id, values)).rejects.toMatchObject({ constraint });
});

test('一輪的筆數是一欄一項；還沒做完的沒有完成時間', async () => {
  await expect(add('imports.run', { source: 'fake', counts: '[]' as never })).rejects.toMatchObject({ constraint: 'run_counts_object' });
  expect(await db.selectFrom('imports.run').select(['counts', 'finished_at']).where('id', '=', last_run_id).executeTakeFirstOrThrow()).toEqual({ counts: {}, finished_at: null });
});

test('核對筆數：四種狀態加起來等於來源現在的筆數，來源已經刪掉的另外算；沒轉完的欄位也列出來', async () => {
  const source = 'count';
  const last_run_id = (await add('imports.run', { source })).id;
  const missing_since = new Date();
  const linked = async (values: Partial<Values<'imports.source_row'>> = {}) => addLink((await addRow({ source, last_run_id, ...values })).id);
  await linked();
  await linked({ unresolved: { 備用欄: '沒有地方放' } });
  await linked({ missing_since, unresolved: { 備用欄: '沒有地方放' } });
  await addRow({ source, last_run_id, state: 'pending', reason: '對不到病人' });
  await addRow({ source, last_run_id, state: 'pending', reason: '對不到病人', missing_since });
  await addRow({ source, last_run_id, state: 'skipped', reason: '決定不轉' });
  await addRow({ source, last_run_id, source_table: '舊申報', state: 'later', reason: '等申報的表建好' });
  const counts = {
    舊病人: { linked: 2, pending: 1, later: 0, skipped: 1, missing: 2, unresolved: 1 },
    舊申報: { linked: 0, pending: 0, later: 1, skipped: 0, missing: 0, unresolved: 0 },
  };
  const check = (expected: Record<string, number>) => checkCounts(db as never, source, expected);
  expect(await check({ 舊病人: 4, 舊申報: 1 })).toEqual({ counts, problems: [] });
  expect(await check({ 舊病人: 4, 舊申報: 1, 空的表: 0 })).toEqual({ counts, problems: [] });
  expect((await check({ 舊病人: 5, 舊申報: 1 })).problems).toEqual(['舊病人：來源有 5 列，這裡記了 4 列']);
  // 整張表漏讀、這裡多出來的表，都算對不上。
  expect((await check({ 舊病人: 4, 舊處方: 3 })).problems).toEqual(['舊處方：來源有 3 列，這裡記了 0 列', '舊申報：來源有 0 列，這裡記了 1 列']);
});

test('核對筆數：漏標一列不見、又漏記一列新的，總數剛好一樣也算對不上', async () => {
  const source = 'swapped';
  const run = async () => (await add('imports.run', { source })).id;
  const { id } = await addRow({ source, last_run_id: await run() });
  await addLink(id);
  const problems = async () => (await checkCounts(db as never, source, { 舊病人: 1 })).problems;
  expect(await problems()).toEqual([]);
  await run();
  expect(await problems()).toEqual(['舊病人：1 列最近一輪沒有讀到，也沒有標來源已經找不到']);
  // 標了不見的，就不用是最近一輪讀到的。
  await saveAs(db, ACTOR, (trx) => updateRow(trx, 'imports.source_row', { id, version: 1 }, { missing_since: new Date() }));
  expect((await checkCounts(db as never, source, {})).problems).toEqual([]);
});

test('核對筆數：標「轉好了」卻沒有任何一筆對照，筆數對得上也算失敗；來源已經刪掉的也一樣', async () => {
  const source = 'unlinked';
  const last_run_id = (await add('imports.run', { source })).id;
  await addLink((await addRow({ source, last_run_id })).id);
  await addRow({ source, last_run_id });
  await addRow({ source, last_run_id, missing_since: new Date() });
  expect((await checkCounts(db as never, source, { 舊病人: 2 })).problems).toEqual(['舊病人：2 列標「轉好了」，卻沒有對到任何一筆']);
});

test('核對筆數：輪次記成別的來源的，或這個來源一輪都沒有，都算沒讀到', async () => {
  const source = 'wrong-run';
  const row = async (last_run_id: string) => addLink((await addRow({ source, last_run_id })).id);
  const problems = async (count: number) => (await checkCounts(db as never, source, { 舊病人: count })).problems;
  await row(last_run_id);
  expect(await problems(1)).toEqual(['舊病人：1 列最近一輪沒有讀到，也沒有標來源已經找不到']);
  const mine = (await add('imports.run', { source })).id;
  await row(mine);
  await row((await add('imports.run', { source: 'other' })).id);
  expect(await problems(3)).toEqual(['舊病人：2 列最近一輪沒有讀到，也沒有標來源已經找不到']);
});
