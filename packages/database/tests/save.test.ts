// 用真的升級檔建好的表，測每張表都一樣的規矩：誰存的、版本、待確認、型別。拿 accounts.staff 當例子。
import { fileURLToPath } from 'node:url';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { asDay, ChangedError, type Day, deleteRow, type CommonColumns, migrate, openDatabase, readMigrations, type Review, saveAs, SYSTEM_ACCOUNT_ID, updateRow } from '../src/index.ts';

type Tables = {
  'accounts.staff': CommonColumns & { name: string | null; role: string | null; national_id: string | null; start_date: Day | null; end_date: Day | null };
  'accounts.account': CommonColumns & { login_name: string };
};
const SYSTEM = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
const STAFF: Record<'name' | 'role' | 'national_id', string | null> & Record<'start_date' | 'end_date', Day | null> = { name: '測試醫師', role: 'doctor', national_id: null, start_date: null, end_date: null };

let database: TestDatabase;
let db: Kysely<Tables>;
let other: Kysely<Tables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<Tables>();
  other = openDatabase(database.url, () => {}).withTables<Tables>();
});
afterAll(async () => {
  await db?.destroy();
  await other?.destroy();
  await database?.stop();
});

const add = (values: Partial<typeof STAFF> & { imported?: boolean; review?: Review } = {}, actor = SYSTEM) =>
  saveAs(db, actor, (trx) => trx.insertInto('accounts.staff').values({ ...STAFF, ...values }).returningAll().executeTakeFirstOrThrow());
const read = (id: string) => db.selectFrom('accounts.staff').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

test('新增與修改：資料庫填時間、帳號、電腦與版本，建立的那一組不變', async () => {
  const account = await saveAs(db, SYSTEM, (trx) => trx.insertInto('accounts.account').values({ login_name: 'front-desk' }).returning('id').executeTakeFirstOrThrow());
  const created = await add();
  expect(created).toMatchObject({ version: 1, imported: false, review: null, created_by: '1', created_host: '測試電腦', updated_by: '1', updated_host: '測試電腦' });
  expect(Math.abs(created.created_at.getTime() - Date.now())).toBeLessThan(60_000);

  expect(await saveAs(db, { account: account.id, host: '櫃台' }, (trx) => updateRow(trx, 'accounts.staff', created, { name: '改名' }))).toBe(2);
  const updated = await read(created.id);
  expect(updated).toEqual({ ...created, name: '改名', version: 2, updated_by: account.id, updated_host: '櫃台', updated_at: updated.updated_at });
  expect(updated.updated_at.getTime()).toBeGreaterThan(created.updated_at.getTime());
});

test('自己填的時間、帳號、電腦與版本不算數', async () => {
  const forged = { created_at: '2000-01-01', created_by: 99, created_host: '假的', updated_at: '2000-01-01', updated_by: 99, updated_host: '假的' };
  const { id } = await saveAs(db, SYSTEM, async (trx) => (await sql<{ id: string }>`insert into accounts.staff (name, role, created_at, created_by, created_host, updated_at, updated_by, updated_host, version)
    values ('甲', 'nurse', ${sql.join(Object.values(forged))}, 7) returning id`.execute(trx)).rows[0]!);
  const inserted = await read(id);
  expect(inserted).toMatchObject({ version: 1, created_by: '1', created_host: '測試電腦', updated_by: '1', updated_host: '測試電腦' });
  await saveAs(db, SYSTEM, (trx) => trx.updateTable('accounts.staff').set(forged as never).where('id', '=', id).execute());
  expect(await read(id)).toEqual({ ...inserted, version: 2, updated_at: expect.any(Date) });
  expect((await read(id)).updated_at.getFullYear()).toBeGreaterThan(2000);
});

test('兩邊同時改同一筆：後存的等前一個存完才失敗，知道是有人改過；整次交易退回', async () => {
  const row = await add();
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let firstSaved = () => {};
  const saved = new Promise<void>((resolve) => { firstSaved = resolve; });
  const first = saveAs(db, SYSTEM, async (trx) => {
    await updateRow(trx, 'accounts.staff', row, { name: '先存的' });
    firstSaved();
    await held;
  });
  await saved;
  const second = saveAs(other, SYSTEM, async (trx) => {
    await trx.insertInto('accounts.staff').values({ ...STAFF, name: '一起存的' }).execute();
    await updateRow(trx, 'accounts.staff', row, { name: '後存的' });
  }).catch((error: unknown) => error);
  // 後存的真的在等前一個，不是還沒開始。
  await expect.poll(async () => (await sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(db)).rows.length).toBe(1);
  release();
  await first;
  const error = await second;
  expect(error).toBeInstanceOf(ChangedError);
  expect(error).toMatchObject({ statusCode: 409, message: '剛才有人改過，請重新讀取後再存' });
  expect(await read(row.id)).toMatchObject({ name: '先存的', version: 2 });
  expect(await db.selectFrom('accounts.staff').select('id').where('name', '=', '一起存的').execute()).toEqual([]);
});

test('已經被刪掉的也算有人改過；其他的錯誤不會被當成有人改過', async () => {
  const row = await add();
  await expect(saveAs(db, SYSTEM, (trx) => updateRow(trx, 'accounts.staff', row, { name: '' }))).rejects.toMatchObject({ code: '23514' });
  await saveAs(db, SYSTEM, (trx) => trx.deleteFrom('accounts.staff').where('id', '=', row.id).execute());
  await expect(saveAs(db, SYSTEM, (trx) => updateRow(trx, 'accounts.staff', row, { name: '改名' }))).rejects.toBeInstanceOf(ChangedError);
});

test('沒有帶版本：不存，不會蓋掉先存的', async () => {
  const row = await add();
  for (const version of [undefined, null, '1', Number.NaN]) await expect(saveAs(db, SYSTEM, (trx) => updateRow(trx, 'accounts.staff', { id: row.id, version: version as number }, { name: '後存的' }))).rejects.toThrow('版本');
  expect(await read(row.id)).toEqual(row);
});

test('待確認的項目不能拿掉；可以加、可以標處理完、重新轉入時可以換原本的內容', async () => {
  const end_date = { raw: '不明', reason: '看不懂' };
  const row = await add({ imported: true, review: { end_date } });
  const change = async (review: Review | null) => saveAs(db, SYSTEM, async (trx) => updateRow(trx, 'accounts.staff', await read(row.id), { review }));
  for (const review of [null, { role: end_date }]) await expect(change(review)).rejects.toMatchObject({ code: '23514', column: 'review' });
  await change({ end_date: { ...end_date, raw: '民國' }, role: end_date });
  await change({ end_date: { ...end_date, resolved_at: '2026-12-27T09:00:00+08:00' }, role: end_date });
});

test('刪除也帶著讀到的版本：有人先改過的不刪，刪過的、沒帶版本的也擋下；只刪指定的那一筆', async () => {
  const [row, other] = [await add(), await add()];
  const remove = (version: number) => saveAs(db, SYSTEM, (trx) => deleteRow(trx, 'accounts.staff', { id: row.id, version }));
  await saveAs(db, SYSTEM, (trx) => updateRow(trx, 'accounts.staff', row, { name: '先存的' }));
  await expect(remove(1)).rejects.toBeInstanceOf(ChangedError);
  for (const version of [undefined, null, '2', Number.NaN]) await expect(remove(version as number)).rejects.toThrow('版本');
  expect(await read(row.id)).toMatchObject({ name: '先存的', version: 2 });
  await remove(2);
  expect(await db.selectFrom('accounts.staff').select('id').where('id', 'in', [row.id, other.id]).execute()).toEqual([{ id: other.id }]);
  await expect(remove(2)).rejects.toBeInstanceOf(ChangedError);
});

test('刪除時還有別的資料連著：說得出是哪一條規則，不會當成有人改過', async () => {
  const row = await add();
  await saveAs(db, SYSTEM, (trx) => sql`insert into accounts.account (login_name, staff_id) values ('linked', ${row.id})`.execute(trx));
  await expect(saveAs(db, SYSTEM, (trx) => deleteRow(trx, 'accounts.staff', row))).rejects.toMatchObject({ code: '23503', constraint: 'account_staff_id_fkey' });
});

test('只改指定的那一筆', async () => {
  const [one, two] = [await add(), await add()];
  await saveAs(db, SYSTEM, (trx) => updateRow(trx, 'accounts.staff', one, { name: '只改我' }));
  expect(await read(two.id)).toEqual(two);
});

test('沒有說是哪個帳號、哪台電腦就存檔：擋下，用過的連線也不會留著上一個人', async () => {
  const row = await add();
  const insert = () => db.insertInto('accounts.staff').values(STAFF).execute();
  for (let time = 0; time < 3; time += 1) await expect(insert()).rejects.toMatchObject({ code: 'V0002' });
  await expect(db.updateTable('accounts.staff').set({ name: '改名' }).where('id', '=', row.id).execute()).rejects.toMatchObject({ code: 'V0002' });
  await expect(add({}, { account: '', host: '櫃台' })).rejects.toMatchObject({ code: 'V0002' });
  await expect(add({}, { account: '1', host: '' })).rejects.toMatchObject({ code: 'V0002' });
  await expect(add({}, { account: '999', host: '櫃台' })).rejects.toMatchObject({ code: '23503' });
  expect((await sql`select current_setting('clinova.account', true) as account, current_setting('clinova.host', true) as host`.execute(db)).rows).toEqual([{ account: '', host: '' }]);
  expect(await read(row.id)).toEqual(row);
  // 從來沒有設定過的連線。
  const fresh = openDatabase(database.url, () => {}).withTables<Tables>();
  await expect(fresh.insertInto('accounts.staff').values(STAFF).execute()).rejects.toMatchObject({ code: 'V0002' });
  await fresh.destroy();
});

test('是不是轉入的，存進去就不能改', async () => {
  const row = await add();
  await expect(saveAs(db, SYSTEM, (trx) => trx.updateTable('accounts.staff').set({ imported: true } as never).where('id', '=', row.id).execute())).rejects.toMatchObject({ code: '23514', column: 'imported' });
});

const NAME = { raw: '□大同', reason: '有字顯示不出來' };
test('只有轉入可以空白的欄位：轉入而且標了待確認才存得進去；還空著不能標處理完', async () => {
  const missing = { name: null, imported: true };
  const row = await add({ ...missing, review: { name: NAME } });
  expect(row).toMatchObject({ name: null, imported: true, review: { name: NAME } });
  const required = { code: '23514', constraint: 'staff_name_required' };
  await expect(add({ name: null })).rejects.toMatchObject(required);
  await expect(add({ name: null, review: { name: NAME } })).rejects.toMatchObject(required);
  await expect(add(missing)).rejects.toMatchObject(required);
  await expect(add({ ...missing, review: { role: NAME } })).rejects.toMatchObject(required);
  const resolved = { name: { ...NAME, resolved_at: '2026-12-27T09:00:00+08:00' } };
  await expect(add({ ...missing, review: resolved })).rejects.toMatchObject(required);
  await expect(saveAs(db, SYSTEM, (trx) => updateRow(trx, 'accounts.staff', row, { review: resolved }))).rejects.toMatchObject(required);
  await saveAs(db, SYSTEM, (trx) => updateRow(trx, 'accounts.staff', row, { name: '王大同', review: resolved }));
  expect((await read(row.id)).review).toEqual(resolved);
});

test.each<[string, unknown]>([
  ['空的', {}],
  ['不是物件', ['name']],
  ['沒有原本的內容', { name: { reason: '看不懂' } }],
  ['沒有原因', { name: { raw: 'x' } }],
  ['原因是空白', { name: { raw: 'x', reason: ' ' } }],
  ['原因是全形空白', { name: { raw: 'x', reason: '　' } }],
  ['原因不是文字', { name: { raw: 'x', reason: 1 } }],
  ['多寫的欄名', { name: { ...NAME, resolvedAt: '2026-12-27T09:00:00Z' } }],
  ['處理完的時間是空的', { name: { ...NAME, resolved_at: null } }],
  ['處理完的時間沒有時區', { name: { ...NAME, resolved_at: '2026-12-27T09:00:00' } }],
  ['處理完的時間不存在', { name: { ...NAME, resolved_at: '2026-13-27T09:00:00Z' } }],
  ['其中一項寫錯', { name: NAME, role: { raw: 'x' } }],
  ['這張表沒有的欄位', { nmae: NAME }],
])('待確認寫錯：%s', async (_name, review) => {
  await expect(add({ review: (Array.isArray(review) ? JSON.stringify(review) : review) as Review })).rejects.toMatchObject({ code: '23514' });
});

test.each<[string, Review]>([
  ['原本就是空的', { name: { raw: null, reason: '來源沒有填' } }],
  ['存不進資料庫的字元', { name: { raw: { hex: '00ff' }, reason: '有存不進去的字元' }, role: { raw: 'x', reason: '看不懂', resolved_at: '2026-12-27T01:00:00.123Z' } }],
])('待確認照原樣存：%s', async (_name, review) => expect((await add({ review })).review).toEqual(review));

const SPACES = ['\t', '\n', '\v', '\f', '\r', ' ', '\u00a0', '\u1680', '\u2000', '\u2005', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff'];
test('一行文字：前後的空白、換行、空字串都擋下，每一種空白都算', async () => {
  for (const value of ['', ...SPACES, ...SPACES.flatMap((space) => [`${space}甲`, `甲${space}`]), '甲\n乙', '甲\r乙', '甲\u0085乙', '甲\u2028乙']) {
    await expect(add({ national_id: value }), JSON.stringify(value)).rejects.toMatchObject({ code: '23514' });
  }
  for (const value of ['甲', '王 小明', '王　小明', '𠮷', '0', '-']) expect((await add({ national_id: value })).national_id).toBe(value);
});

const cast = async (type: string, value: string) => (await sql<{ value: string }>`select ${value}::text::${sql.raw(type)} as value`.execute(db)).rows[0]!.value;
test('多行文字：只有空白的擋下，換行與前後的空白照存', async () => {
  for (const value of ['', ...SPACES, ' \n　']) await expect(cast('core.note', value), JSON.stringify(value)).rejects.toMatchObject({ code: '23514' });
  expect(await cast('core.note', ' 第一行\n第二行 ')).toBe(' 第一行\n第二行 ');
});

test('數字：照原本的小數存；負的、不是數字的、無限大的、超過 8 位小數的報錯', async () => {
  for (const value of ['0', '0.3333', '0.12345678', '123456789012.12345678', '1.50']) expect(await cast('core.amount', value)).toBe(value);
  for (const value of ['-0.01', '-1', 'NaN', 'Infinity', '-Infinity', '0.123456789', '0.30000000000000004']) await expect(cast('core.amount', value), value).rejects.toMatchObject({ code: '23514' });
});

test('日期：原樣拿回來，不受時區影響；超出 1850 到 2999 年、不存在的報錯', async () => {
  for (const value of ['1850-01-01', '1926-12-25', '2999-12-31']) expect((await add({ start_date: asDay(value) })).start_date).toBe(value);
  for (const value of ['1849-12-31', '3000-01-01', 'infinity', '-infinity']) await expect(add({ start_date: value as Day }), value).rejects.toMatchObject({ code: '23514' });
  await expect(add({ start_date: asDay('2026-02-30') })).rejects.toMatchObject({ code: '22008' });
});

test('資料庫會猜的日期寫法，程式這邊先擋', () => {
  for (const value of ['890101', '0890101', '2026-12-26T16:30:00.000Z', '01/02/2026', 'today', '2026-1-2', '2026-01-02\n', '', '0115-12-27', '1849-12-31', '3000-01-01']) expect(() => asDay(value), value).toThrow('YYYY-MM-DD');
  for (const value of ['1850-01-01', '2999-12-31']) expect(asDay(value)).toBe(value);
  // @ts-expect-error 一般的文字不能直接當日期：Day 退回 string 的話，型別檢查會失敗。
  const day: Day = '890101';
  expect(day).toBe('890101');
});

test('陣列裡的日期與數字也原樣拿', async () => {
  const { rows } = await sql`select array['2026-01-01'::core.day::date, null] as days, array[123456789012.12345678] as amounts`.execute(db);
  expect(rows).toEqual([{ days: ['2026-01-01', null], amounts: ['123456789012.12345678'] }]);
});

test('兩邊互相等對方：資料庫取消的那一邊回報剛才有人改過，另一邊照常存進去', async () => {
  const [a, b] = [await add({ name: '甲' }), await add({ name: '乙' })];
  let ready = 0;
  let open = () => {};
  const both = new Promise<void>((resolve) => { open = resolve; });
  // 各自先改一筆，兩邊都改好了才去改對方那一筆
  const swap = (connection: Kysely<Tables>, first: typeof a, second: typeof a) => saveAs(connection, SYSTEM, async (trx) => {
    await updateRow(trx, 'accounts.staff', first, { role: 'nurse' });
    if (++ready === 2) open();
    await both;
    await updateRow(trx, 'accounts.staff', second, { role: 'nurse' });
  });
  const results = await Promise.allSettled([swap(db, a, b), swap(other, b, a)]);
  expect(results.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(results.find((one) => one.status === 'rejected')).toMatchObject({ reason: { name: 'ChangedError', cause: { code: '40P01' } } });
  expect([(await read(a.id)).version, (await read(b.id)).version]).toEqual([2, 2]);
});
