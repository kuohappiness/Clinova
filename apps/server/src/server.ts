import { buildApp } from './app.ts';
import { openDatabase } from './database.ts';
import type { LogTarget } from './logging.ts';

export interface ServerOptions {
  databaseUrl: string;
  host: string;
  /** 0 是由系統挑一個空的埠（測試用）。 */
  port: number;
  webRoot: string;
  log?: LogTarget;
}

export interface RunningServer {
  url: string;
  close: () => Promise<void>;
}

export async function startServer({ databaseUrl, host, port, webRoot, log = false }: ServerOptions): Promise<RunningServer> {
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
