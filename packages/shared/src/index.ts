import { z } from 'zod';

/** 主機與資料庫的狀態（GET /api/health）。 */
export const Health = z.object({
  database: z.enum(['ok', 'down']),
});
export type Health = z.infer<typeof Health>;
