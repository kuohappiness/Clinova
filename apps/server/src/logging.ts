// 主機的 log 只留查得出問題的線索，不留可能帶著病人資料的東西：網址、請求的內容、錯誤訊息的原文（資料庫的錯誤會附上送進去的值）。
import { type FastifyServerOptions, LogController } from 'fastify';

/** log 寫到哪裡：true 是標準輸出，false 不記；測試給自己的去處。 */
export type LogTarget = boolean | { write: (line: string) => void };

/** 錯誤只記種類、代碼和出錯的位置。 */
function describeError(error: Error & { code?: unknown }): { type: string; code: unknown; message: string; stack: string } {
  const at = (error.stack ?? '').split('\n').filter((line) => /^ {4}at /.test(line)).join('\n');
  return { type: error.name, code: error.code, message: '（原文不記）', stack: at };
}

/** 錯誤放在哪個欄位都換掉：資料庫的錯誤有 detail 這種欄位，原樣輸出會帶出送進去的值。不是錯誤的照舊。 */
const quiet = (value: unknown) => (value instanceof Error ? describeError(value) : value);

class QuietLogController extends LogController {
  // 原本這一句會印出整個網址。
  override headersAlreadySent(...[, request, reply]: Parameters<LogController['headersAlreadySent']>): void {
    reply.log.warn({ route: request.routeOptions.url }, '回應已經送出又再送一次，可能漏了 return reply');
  }
}

export function loggingOptions(target: LogTarget): Pick<FastifyServerOptions, 'logger' | 'logController'> {
  return {
    logController: new QuietLogController({ disableRequestLogging: true }),
    logger: target !== false && {
      ...(target === true ? {} : { stream: target }),
      formatters: { log: (fields) => Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, quiet(value)])) },
      serializers: { req: () => ({}), res: () => ({}) },
      hooks: {
        // 只給錯誤、沒寫說明時，pino 會拿錯誤的原文當說明。
        logMethod(args, method) {
          const [first, ...rest] = args as unknown[];
          const isError = first instanceof Error || (first as { err?: unknown } | null)?.err instanceof Error;
          if (isError && rest[0] === undefined) method.apply(this, [first, '發生錯誤']);
          // 說明裡用 %s 帶進來的錯誤也只留種類。
          else method.apply(this, [first, ...rest.map((value) => (value instanceof Error ? value.name : value))] as typeof args);
        },
      },
    },
  };
}
