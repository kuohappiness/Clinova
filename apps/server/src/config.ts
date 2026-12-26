import { z } from 'zod';

const Config = z.object({
  /** 資料庫的連線網址。裡面可能有密碼：不印進 log，也不寫進 repo。 */
  DATABASE_URL: z.string().min(1),
  /** 預設只有這台電腦連得到；要給其他電腦連時才明確設定。空的要擋：空字串會變成全部的網路都連得到。 */
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().max(65_535)).default(8080),
});
export type Config = z.infer<typeof Config>;

/** 讀環境變數。缺了或寫錯時只說是哪一個，不印出內容。 */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = Config.safeParse(env);
  if (result.success) return result.data;
  const names = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
  throw new Error(`環境變數沒設或寫錯：${names.join('、')}`);
}
