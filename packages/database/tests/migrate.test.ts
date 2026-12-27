import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { migrate, readMigrations } from '../src/index.ts';

let database: TestDatabase;
let client: Client;
let root = '';
beforeAll(async () => {
  database = await startTestDatabase();
  client = new Client({ connectionString: database.url });
  await client.connect();
});
afterAll(async () => {
  await client?.end();
  await database?.stop();
});
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'migrate-')); });
afterEach(async () => {
  rmSync(root, { recursive: true, force: true });
  await client.query('drop schema if exists core cascade; drop schema public cascade; create schema public');
});

function write(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}
const run = () => migrate(database.url, readMigrations(root));
const tables = async () => (await client.query("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map(({ tablename }) => tablename);
const ledger = async () => (await client.query('select number from core.migration order by 1')).rows.map(({ number }) => number);

const ONE = { 'packages/database/migrations/0001-one.sql': 'create table one (n int);' };
const TWO = { 'modules/visits/migrations/0002-two.sql': 'create table two (n int); insert into one values (2);' };

test('照號碼跑，不照資料夾；再啟動一次什麼都不做；之後只跑新的', async () => {
  write({ 'modules/visits/migrations/0001-one.sql': ONE['packages/database/migrations/0001-one.sql'], 'modules/billing/migrations/0010-two.sql': 'insert into one values (1);' });
  expect(await run()).toEqual(['modules/visits/migrations/0001-one.sql', 'modules/billing/migrations/0010-two.sql']);
  expect(await run()).toEqual([]);
  write({ 'modules/accounts/migrations/0011-three.sql': 'create table three (n int);' });
  expect(await run()).toEqual(['modules/accounts/migrations/0011-three.sql']);
  expect([await tables(), await ledger()]).toEqual([['one', 'three'], [1, 10, 11]]);
});

test('中間一個檔失敗：全部退回，說是哪一個檔、第幾行；改好之後從頭跑', async () => {
  write({ ...ONE, 'modules/visits/migrations/0002-two.sql': 'create table two (n int);\ninsert into one\nselect missing from two;' });
  await expect(run()).rejects.toThrow('資料庫升級失敗，全部退回：modules/visits/migrations/0002-two.sql 第 3 行（42703，column "missing" does not exist）');
  expect(await tables()).toEqual([]);
  expect((await client.query("select to_regclass('core.migration') as ledger")).rows).toEqual([{ ledger: null }]);
  write(TWO);
  expect(await run()).toHaveLength(2);
  expect(await tables()).toEqual(['one', 'two']);
});

test('失敗的說明不帶出資料的內容', async () => {
  write({ ...ONE, 'modules/visits/migrations/0002-two.sql': "alter table one add unique (n), add word text; insert into one values (77123); insert into one values (77123);" });
  const error = await run().catch((reason: Error) => reason) as Error;
  expect(error.message).toBe('資料庫升級失敗，全部退回：modules/visits/migrations/0002-two.sql（23505，public.one，one_n_key）');
  write({ 'modules/visits/migrations/0002-two.sql': "insert into one values ('find-me'::text::int);" });
  const cast = await run().catch((reason: Error) => reason) as Error;
  expect(cast.message).toContain('22P02');
  expect(`${cast.message}${cast.stack}${JSON.stringify(cast)}${cast.cause}`).not.toContain('find-me');
});

test('兩個主程式同時啟動：只跑一次', async () => {
  write({ 'packages/database/migrations/0001-one.sql': 'create table one (n int); insert into one values (1); select pg_sleep(0.3);' });
  const results = await Promise.all([run(), run(), run()]);
  expect(results.flat()).toEqual(['packages/database/migrations/0001-one.sql']);
  expect((await client.query('select n from one')).rows).toEqual([{ n: 1 }]);
});

test.each([
  ['改掉已經跑過的檔', () => write({ ...TWO, 'modules/visits/migrations/0002-two.sql': 'create table two (n int); -- 改過' }), '已經跑過的升級檔被改掉了：modules/visits/migrations/0002-two.sql'],
  ['改掉已經跑過的檔名', () => { rmSync(join(root, 'modules'), { recursive: true }); write({ 'modules/visits/migrations/0002-second.sql': TWO['modules/visits/migrations/0002-two.sql'] }); }, '已經跑過的升級檔被改掉了：modules/visits/migrations/0002-second.sql'],
  ['刪掉已經跑過的檔', () => rmSync(join(root, 'modules'), { recursive: true }), '資料庫跑過 0002-two.sql，這一版的程式卻沒有這個檔'],
  ['新的檔號碼比跑過的小', () => write({ 'modules/visits/migrations/0001-late.sql': '' }), '流水號重複：'],
])('擋下，資料庫不變：%s', async (_name, change, message) => {
  write({ ...ONE, ...TWO });
  await run();
  change();
  write({ 'modules/visits/migrations/0003-three.sql': 'create table three (n int);' });
  await expect(async () => run()).rejects.toThrow(message);
  expect([await tables(), await ledger()]).toEqual([['one', 'two'], [1, 2]]);
});

test('新的檔補在跑過的中間：擋下', async () => {
  write({ ...ONE, 'modules/visits/migrations/0003-three.sql': 'create table three (n int);' });
  await run();
  write(TWO);
  await expect(run()).rejects.toThrow('modules/visits/migrations/0002-two.sql 的流水號比已經跑過的還小');
  expect(await tables()).toEqual(['one', 'three']);
});

test('只差換行的寫法不算改過', async () => {
  write({ 'packages/database/migrations/0001-one.sql': 'create table one (\nn int);\n' });
  await run();
  write({ 'packages/database/migrations/0001-one.sql': 'create table one (\r\nn int);\r\n' });
  expect(await run()).toEqual([]);
});

test.each(['commit;', 'rollback;', 'commit; begin;'])('升級檔自己結束交易會被發現：%s', async (sql) => {
  write({ 'packages/database/migrations/0001-one.sql': `create table one (n int); ${sql}` });
  await expect(run()).rejects.toThrow('升級檔裡不能有 begin、commit、rollback：packages/database/migrations/0001-one.sql');
});

test('流水號重複、檔名寫錯：讀的時候就擋', () => {
  write({ ...ONE, 'modules/visits/migrations/0001-other.sql': '' });
  expect(() => readMigrations(root)).toThrow('升級檔的流水號重複：packages/database/migrations/0001-one.sql、modules/visits/migrations/0001-other.sql');
  for (const name of ['2-two.sql', '0002-two.SQL', '0002_two.sql', '0002-two.sql.bak', 'readme.md']) {
    rmSync(join(root, 'modules'), { recursive: true, force: true });
    write({ [`modules/visits/migrations/${name}`]: '' });
    expect(() => readMigrations(root)).toThrow(`modules/visits/migrations/${name}`);
  }
});

test('資料庫連不上：說連不上，不帶出連線的內容', async () => {
  const error = await migrate('postgres://nobody:find-me@127.0.0.1:1/none', []).catch((reason: Error) => reason) as Error;
  expect(error.message).toBe('資料庫連不上，沒辦法檢查要不要升級（ECONNREFUSED）');
});
