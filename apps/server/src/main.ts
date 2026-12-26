// 主程式的進入點：pnpm start。設定都從環境變數讀（config.ts）。
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import { startServer } from './server.ts';

const config = loadConfig(process.env);
const server = await startServer({
  databaseUrl: config.DATABASE_URL,
  host: config.HOST,
  port: config.PORT,
  webRoot: fileURLToPath(new URL('../../web/dist', import.meta.url)),
  log: true,
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void server.close());
