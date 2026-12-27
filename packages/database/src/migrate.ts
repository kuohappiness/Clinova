// 資料庫的升級：packages/database 與每個模組的 migrations/ 底下，一次改表一個 SQL 檔，檔名開頭是全系統共用的流水號。
// 跑過哪些記在 core.migration；主程式每次啟動時補跑還沒跑過的，全部放在同一次交易，失敗就整個退回。
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { SYSTEM_ACCOUNT_ID } from './save.ts';

export interface Migration {
  number: number;
  /** 從 repo 根目錄算的路徑，出錯時用來說是哪一個檔。 */
  file: string;
  name: string;
  sql: string;
  sha256: string;
}

const NAME = /^(\d{4})-[a-z0-9-]+\.sql$/;

/** 讀出全部的升級檔，照號碼排好；檔名寫錯或號碼重複就丟錯誤。 */
export function readMigrations(root: string): Migration[] {
  const modules = existsSync(join(root, 'modules')) ? readdirSync(join(root, 'modules')).map((name) => `modules/${name}`) : [];
  const found = ['packages/database', ...modules].flatMap((owner) => {
    const folder = `${owner}/migrations`;
    return existsSync(join(root, folder)) ? readdirSync(join(root, folder)).map((name) => read(root, folder, name)) : [];
  }).sort((a, b) => a.number - b.number);
  found.forEach((migration, index) => {
    const previous = found[index - 1];
    if (previous?.number === migration.number) throw new Error(`升級檔的流水號重複：${previous.file}、${migration.file}`);
  });
  if (!found.length) throw new Error('一個升級檔都沒讀到：程式的資料夾不完整');
  return found;
}

function read(root: string, folder: string, name: string): Migration {
  const file = `${folder}/${name}`;
  const number = NAME.exec(name)?.[1];
  if (!number) throw new Error(`升級檔的檔名要像 0001-create-staff.sql：${file}`);
  // Windows 取出來的換行可能不同，內容還是同一份。
  const sql = readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n');
  return { number: Number(number), file, name, sql, sha256: createHash('sha256').update(sql).digest('hex') };
}

/** 任意挑的號碼：兩個主程式同時啟動時，後到的等前一個做完，再看還有沒有要跑的。 */
const LOCK = 20_261_227;

/** 補跑還沒跑過的升級檔，回傳跑了哪幾個檔。失敗時資料庫維持原樣。 */
export async function migrate(url: string, migrations: Migration[]): Promise<string[]> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 3_000 });
  // 連線中途斷掉時，正在跑的查詢自己會失敗；沒有人接這個事件整支程式會直接停掉。
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new Error(`資料庫連不上，沒辦法檢查要不要升級（${(error as { code?: unknown }).code ?? '沒有代碼'}）`);
  }
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [LOCK]);
    await client.query(`
      create schema if not exists core;
      create table if not exists core.migration (number int primary key, name text not null, sha256 text not null, ran_at timestamptz not null default now())`);
    const pending = findPending((await client.query<Ran>('select number, name, sha256 from core.migration order by number')).rows, migrations);
    // 別的程式鎖著要改的表時不無限等下去；時區固定，每一台跑出來才會一樣。
    await client.query("select set_config('lock_timeout', '60s', true), set_config('TimeZone', 'Asia/Taipei', true)");
    await client.query("select set_config('clinova.account', $1, true), set_config('clinova.host', $2, true)", [SYSTEM_ACCOUNT_ID, hostname()]);
    for (const migration of pending) {
      try {
        // 用 execute 跑，檔裡寫了 commit、rollback 這類會當場被資料庫拒絕，不會存進一半。
        // 可以延後的限制在每個檔前後都立刻檢查：不然要到最後 commit 才失敗，說不出是哪一個檔。
        await client.query('set constraints all immediate');
        await client.query("select set_config('clinova.migration', $1, true)", [migration.sql]);
        await client.query("do $$ begin execute current_setting('clinova.migration'); end $$");
        await client.query('set constraints all immediate');
      } catch (error) {
        throw new Error(`資料庫升級失敗，全部退回：${migration.file}${describe(error as DatabaseError, migration.sql)}`);
      }
      await client.query('insert into core.migration (number, name, sha256) values ($1, $2, $3)', [migration.number, migration.name, migration.sha256]);
    }
    await client.query('commit');
    return pending.map(({ file }) => file);
  } finally {
    // 還沒 commit 的，斷線時資料庫會整個退回。
    await client.end();
  }
}

type Ran = Pick<Migration, 'number' | 'name' | 'sha256'>;

/** 跑過的要和現在的檔一模一樣，還沒跑的號碼要都在後面；不然每一台的資料庫會長得不一樣。 */
function findPending(ran: Ran[], migrations: Migration[]): Migration[] {
  for (const { number, name, sha256 } of ran) {
    const migration = migrations.find((candidate) => candidate.number === number);
    if (!migration) throw new Error(`資料庫跑過 ${name}，這一版的程式卻沒有這個檔：程式可能比資料庫舊`);
    if (migration.name !== name || migration.sha256 !== sha256) throw new Error(`已經跑過的升級檔被改掉了：${migration.file}。改回原樣，另外寫一個新的檔`);
  }
  const last = ran.at(-1)?.number ?? 0;
  const pending = migrations.filter(({ number }) => !ran.some((done) => done.number === number));
  const late = pending.find(({ number }) => number < last);
  if (late) throw new Error(`${late.file} 的流水號比已經跑過的還小：換成最新的號碼`);
  return pending;
}

type DatabaseError = Error & { code?: string; schema?: string; table?: string; column?: string; constraint?: string; internalPosition?: string; internalQuery?: string };

/** 原文可能帶著資料的內容，只留代碼、位置與名稱；語法錯誤、名稱找不到這類（42 開頭）只講 SQL 本身，才附上原文。 */
function describe({ code, schema, table, column, constraint, internalPosition, internalQuery, message }: DatabaseError, sql: string): string {
  // 錯在函式或 do 裡面時，位置是從那一段算的，不是整個檔，就不寫行號。
  const line = internalPosition && internalQuery === sql ? ` 第 ${sql.slice(0, Number(internalPosition)).split('\n').length} 行` : '';
  const where = [schema && table && `${schema}.${table}`, column, constraint, code?.startsWith('42') && message, code === '0A000' && '升級檔裡不能寫 begin、commit、rollback、savepoint、select into'].filter(Boolean);
  return `${line}（${[code ?? '連線中斷', ...where].join('，')}）`;
}
