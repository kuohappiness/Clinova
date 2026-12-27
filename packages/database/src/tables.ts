import type { ColumnType, GeneratedAlways } from 'kysely';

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
