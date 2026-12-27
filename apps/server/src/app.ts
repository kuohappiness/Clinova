import { type Database, pingDatabase } from '@clinova/database';
import fastifyStatic from '@fastify/static';
import { Health } from '@clinova/shared';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { loggingOptions, type LogTarget } from './logging.ts';

export interface AppOptions {
  db: Database;
  /** 打包好的畫面放在哪個資料夾（apps/web/dist）。 */
  webRoot: string;
  log?: LogTarget;
}

export async function buildApp({ db, webRoot, log = false }: AppOptions): Promise<FastifyInstance> {
  const app = Fastify(loggingOptions(log));

  // 關閉時還在處理的請求，回應完就斷線：不然瀏覽器會留著連線，主程式要等一分多鐘才關得掉，那段時間每一台都連不上。
  let isClosing = false;
  app.addHook('preClose', async () => { isClosing = true; });
  app.addHook('onSend', async (_request, reply) => { if (isClosing) reply.header('connection', 'close'); });

  // 沒處理到的錯誤：原文可能帶著病人的資料，不送到畫面，log 也只記代碼與位置（logging.ts）。
  // 要讓畫面看到說明的，丟帶 4xx statusCode 的錯誤；只用 reply.code(4xx) 的留住代碼，說明換成固定的字。
  const is4xx = (status: number | undefined) => status !== undefined && status >= 400 && status < 500;
  app.setErrorHandler((error: FastifyError | null | undefined, request, reply) => {
    if (is4xx(error?.statusCode)) return reply.send(error);
    request.log.error({ err: error, route: request.routeOptions.url }, '處理請求時出錯');
    if (is4xx(reply.statusCode)) return reply.send({ message: '這個請求沒辦法完成' });
    return reply.code(500).send({ message: '主機出錯了' });
  });

  // 只在通與不通改變時記一次，不讓每次查詢都多一行。
  let wasUp = true;
  app.get('/api/health', async (request, reply) => {
    const error = await pingDatabase(db);
    const isUp = error === undefined;
    if (isUp !== wasUp) {
      if (isUp) request.log.info('資料庫連上了');
      else request.log.error({ err: error }, '資料庫連不上');
      wasUp = isUp;
    }
    return reply.code(isUp ? 200 : 503).send(Health.parse({ database: isUp ? 'ok' : 'down' }));
  });

  await app.register(fastifyStatic, { root: webRoot });
  return app;
}
