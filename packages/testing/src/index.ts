// 測試用的資料庫：每次呼叫都給一個全新的空資料庫，測完就丟，不碰電腦上其他的資料庫。
// 有 CLINOVA_TEST_DATABASE_URL（CI）就在那台伺服器上開一個新的資料庫；沒有就用本機裝的 PostgreSQL 18 起一個暫時的伺服器，
// 只開 socket、不開網路埠。
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chownSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { postgresUser } from './user.ts';

const run = promisify(execFile);
const BIN = process.env.CLINOVA_PG_BIN ?? '/usr/lib/postgresql/18/bin';

const PREFIX = 'clinova-pg-';

export interface TestDatabase {
  url: string;
  /** 停掉並刪除；重複呼叫沒關係。 */
  stop: () => Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const shared = process.env.CLINOVA_TEST_DATABASE_URL;
  const { url, stop } = await (shared ? createDatabase(shared) : startServer());
  let stopped: Promise<void> | undefined;
  return { url, stop: () => (stopped ??= stop()) };
}

async function createDatabase(serverUrl: string): Promise<TestDatabase> {
  const name = `test_${randomBytes(8).toString('hex')}`;
  await query(serverUrl, `create database ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return { url: url.href, stop: () => query(serverUrl, `drop database ${name} with (force)`) };
}

async function query(url: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

async function startServer(): Promise<TestDatabase> {
  if (!existsSync(join(BIN, 'postgres'))) {
    throw new Error('找不到 PostgreSQL 18：照 docs/install.md〈系統程式的工具〉安裝，或設定 CLINOVA_PG_BIN、CLINOVA_TEST_DATABASE_URL');
  }
  await removeLeftovers();
  const dir = mkdtempSync(join(tmpdir(), `${PREFIX}${process.pid}-`));
  const data = join(dir, 'data');
  // PostgreSQL 不准用 root 執行；雲端是 root，換成安裝時建好的 postgres 使用者。
  const user = postgresUser();
  if (user) chownSync(dir, user.uid, user.gid);
  const options = { cwd: dir, ...user };
  try {
    await run(join(BIN, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync'], options);
    await run(join(BIN, 'pg_ctl'), ['start', '-D', data, '-w', '-l', join(dir, 'log'), '-o', `-F -c listen_addresses='' -k ${dir}`], options);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return { url: serverUrl(dir), stop: () => stopServer(dir) };
}

const serverUrl = (dir: string) => `postgres://postgres@localhost/postgres?host=${encodeURIComponent(dir)}`;

async function stopServer(dir: string): Promise<void> {
  try {
    await run(join(BIN, 'pg_ctl'), ['stop', '-D', join(dir, 'data'), '-m', 'immediate', '-w'], { cwd: dir, ...postgresUser() });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 測試中途被打斷（Ctrl+C、逾時）時來不及收拾：資料夾的名稱記著是哪個行程開的，那個行程不在了就停掉、刪掉。 */
async function removeLeftovers(): Promise<void> {
  for (const name of readdirSync(tmpdir())) {
    const pid = Number(/^clinova-pg-(\d+)-/.exec(name)?.[1]);
    if (!pid || isRunning(pid)) continue;
    const dir = join(tmpdir(), name);
    try {
      // 連得上才停：電腦重開後，留下的行程編號可能已經是別的程式的，照編號停會停錯。
      const isUp = await query(serverUrl(dir), 'select 1').then(() => true, () => false);
      if (isUp) await stopServer(dir);
      else rmSync(dir, { recursive: true, force: true });
    } catch {
      // 別的使用者留下的刪不掉，不影響這次測試。
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
