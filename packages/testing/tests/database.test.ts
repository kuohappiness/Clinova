import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chownSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../src/index.ts';
import { postgresUser } from '../src/user.ts';

let database: TestDatabase;
beforeAll(async () => { database = await startTestDatabase(); });
afterAll(() => database?.stop());

test('測試用的資料庫是 PostgreSQL 18，全新、空的', async () => {
  const client = new Client({ connectionString: database.url });
  await client.connect();
  try {
    const { rows: [version] } = await client.query('show server_version_num');
    expect(Math.floor(Number(version.server_version_num) / 10_000)).toBe(18);
    const { rows } = await client.query("select tablename from pg_tables where schemaname = 'public'");
    expect(rows).toEqual([]);
  } finally {
    await client.end();
  }
});

// CI 用現成的伺服器，沒有自己起的行程要收拾。
test.skipIf(process.env.CLINOVA_TEST_DATABASE_URL)('測試中途被砍掉：下一次啟動時停掉並刪除留下的資料庫，還在用的不動', async () => {
  const code = `const { startTestDatabase } = await import(${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)}); console.log((await startTestDatabase()).url); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'] });
  const [output] = await once(child.stdout, 'data');
  const left = new URL(String(output).trim()).searchParams.get('host')!;
  child.kill('SIGKILL');
  await once(child, 'exit');
  expect(existsSync(left)).toBe(true);

  await (await startTestDatabase()).stop();
  expect(existsSync(left)).toBe(false);
  expect(execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' })).not.toContain(left);
  expect(existsSync(new URL(database.url).searchParams.get('host')!)).toBe(true);
}, 30_000);

test.skipIf(process.env.CLINOVA_TEST_DATABASE_URL)('留下的行程編號已經是別的程式：只刪資料夾，不停那個程式', async () => {
  const other = spawn('sleep', ['60'], { stdio: 'ignore', ...postgresUser() });
  await once(other, 'spawn');
  // 4194305 超過 Linux 行程編號的上限，一定不在。
  const left = mkdtempSync(join(tmpdir(), 'clinova-pg-4194305-'));
  mkdirSync(join(left, 'data'));
  writeFileSync(join(left, 'data/PG_VERSION'), '18\n');
  writeFileSync(join(left, 'data/postmaster.pid'), `${other.pid}\n${left}/data\n0\n5432\n${left}\n\n\nready\n`);
  const user = postgresUser();
  if (user) for (const path of [left, join(left, 'data'), join(left, 'data/PG_VERSION'), join(left, 'data/postmaster.pid')]) chownSync(path, user.uid, user.gid);
  try {
    await (await startTestDatabase()).stop();
    await setTimeout(200);
    expect([other.exitCode, other.signalCode, existsSync(left)]).toEqual([null, null, false]);
  } finally {
    other.kill('SIGKILL');
  }
}, 30_000);
