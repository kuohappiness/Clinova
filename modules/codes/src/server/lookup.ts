import type { Day } from '@clinova/database';
import type { Kysely } from 'kysely';
import type { CodesTables } from './tables.ts';

export type NhiPrice =
  /** 沒有這個代碼。 */
  | { found: 'unknown' }
  /** 有這個代碼，那天沒有效。 */
  | { found: 'inactive' }
  /** 那天有效；price 是 null 表示官方沒寫價格，不是 0。 */
  | { found: 'active'; price: string | null };

/** 一個健保代碼某一天的支付價或點數。 */
export async function nhiPriceOn(db: Kysely<CodesTables>, code: string, day: Day): Promise<NhiPrice> {
  const active = await db.selectFrom('codes.nhi_item').select('price').where('code', '=', code)
    .where((where) => where.or([where('valid_from', 'is', null), where('valid_from', '<=', day)]))
    .where((where) => where.or([where('valid_to', 'is', null), where('valid_to', '>=', day)]))
    .executeTakeFirst();
  if (active) return { found: 'active', price: active.price };
  const known = await db.selectFrom('codes.nhi_item').select('id').where('code', '=', code).limit(1).executeTakeFirst();
  return { found: known ? 'inactive' : 'unknown' };
}
