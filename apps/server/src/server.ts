import { fileURLToPath } from 'node:url';
import { migrate, type Migration, openDatabase, readMigrations } from '@clinova/database';
import { buildApp } from './app.ts';
import type { LogTarget } from './logging.ts';

export interface ServerOptions {
  databaseUrl: string;
  host: string;
  /** 0 是由系統挑一個空的埠（測試用）。 */
  port: number;
  webRoot: string;
  log?: LogTarget;
  /** 資料庫的升級檔；測試才給自己的。 */
  migrations?: Migration[];
}

export interface RunningServer {
  url: string;
  close: () => Promise<void>;
}

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** 先把資料庫升級到這一版再開始服務；升級失敗或資料庫連不上就丟錯誤、不啟動。 */
export async function startServer({ databaseUrl, host, port, webRoot, log = false, migrations = readMigrations(ROOT) }: ServerOptions): Promise<RunningServer> {
  await migrate(databaseUrl, migrations);
  const db = openDatabase(databaseUrl, () => console.error('資料庫的連線斷了，下次查詢會重新連線'));
  const app = await buildApp({ db, webRoot, log });
  // 先停止收新的連線、等處理中的做完，再關資料庫。
  app.addHook('onClose', () => db.destroy());
  try {
    return { url: await app.listen({ host, port }), close: () => app.close() };
  } catch (error) {
    await app.close();
    throw error;
  }
}
