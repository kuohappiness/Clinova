import type { ColumnType, GeneratedAlways } from 'kysely';

declare const DAY: unique symbol;
/** 西元日期 'YYYY-MM-DD'。只能用 asDay 做：資料庫會把 '890101' 當成 1989 年、把帶時間的截掉，看不出寫錯。
 *  年份的範圍和 core.day 一樣：拿來查詢時資料庫不檢查，民國年補成四位會默默查不到。 */
export type Day = string & { [DAY]: true };

export function asDay(text: string): Day {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text < '1850-01-01' || text > '2999-12-31') throw new RangeError('日期要寫成 YYYY-MM-DD，西元 1850 到 2999 年');
  return text as Day;
}

/** 待確認，一欄一項：原本的內容、原因、處理完的時間（沒有就是還沒處理）。 */
export type Review = Record<string, { raw: unknown; reason: string; resolved_at?: string }>;

/** 資料庫自己填的：讀得到，存檔時不能給。 */
type Stamped<T> = ColumnType<T, never, never>;

/** 每張表都有的欄位（docs/tasks/database-tables.md〈共同的欄位〉），由 core.add_common_columns 加上。 */
export interface CommonColumns {
  id: GeneratedAlways<string>;
  created_at: Stamped<Date>;
  created_by: Stamped<string>;
  created_host: Stamped<string>;
  updated_at: Stamped<Date>;
  updated_by: Stamped<string>;
  updated_host: Stamped<string>;
  /** 更新時由 updateRow 帶著讀到的版本。 */
  version: Stamped<number>;
  imported: ColumnType<boolean, boolean | undefined, never>;
  review: ColumnType<Review | null, Review | null | undefined, Review | null>;
}
