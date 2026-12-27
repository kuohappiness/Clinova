import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import { Pool, types } from 'pg';

/** 這裡不知道有哪些資料表；型別寫在各模組的 tables.ts，模組自己用 db.withTables<…>() 接上。 */
export type Database = Kysely<Record<never, never>>;
/** saveAs 給的交易：主程式的流程拿它依序叫各個模組，模組自己用 trx.withTables<…>() 接上。 */
export type DatabaseTransaction = Transaction<Record<never, never>>;

// 日期照資料庫給的 'YYYY-MM-DD' 原樣拿：pg 預設會轉成這台電腦時區的午夜，換了時區就差一天。
// 編號（bigint）與數字（numeric）pg 本來就給文字，不經過會有誤差的小數；陣列要另外指定。
// 表裡的 core.* 欄位彙整成陣列前要先轉型（day::date、amount::numeric），不然拿到的是一串字。JSON 裡的管不到：巢狀讀取時，編號與金額在 SQL 裡先轉成文字。
const TEXT_ARRAY = types.getTypeParser(1009 as never);
const PARSERS = new Map<number, (value: string) => unknown>([
  [types.builtins.DATE, (value) => value],
  [1182, TEXT_ARRAY], // date[]
  [1231, TEXT_ARRAY], // numeric[]
]);
const getTypeParser = ((oid: number, format?: 'text' | 'binary') =>
  PARSERS.get(oid) ?? types.getTypeParser(oid, format as 'text')) as typeof types.getTypeParser;

export function openDatabase(url: string, onIdleError: (error: Error) => void): Database {
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 3_000, types: { getTypeParser } });
  // 閒置的連線斷掉（例如資料庫重新啟動）時 pg 會丟 error 事件，沒有人接整支程式就會停掉；下次查詢會自己重連。
  pool.on('error', onIdleError);
  return new Kysely({ dialect: new PostgresDialect({ pool }) });
}

/** 問資料庫一聲：通就回 undefined，不通就回錯誤。 */
export async function pingDatabase(db: Database): Promise<Error | undefined> {
  try {
    await sql`select 1`.execute(db);
    return undefined;
  } catch (error) {
    return error as Error;
  }
}
