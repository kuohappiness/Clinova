import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';

/** 還沒有任何資料表；每個模組加自己的資料表時，型別寫在那個模組裡。 */
export type Database = Kysely<Record<never, never>>;

export function openDatabase(url: string, onIdleError: (error: Error) => void): Database {
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 3_000 });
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
