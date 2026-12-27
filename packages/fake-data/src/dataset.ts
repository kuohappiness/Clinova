import { COLUMNS, TABLE_NAMES } from './columns.ts';
import type { ColumnName, TableName } from './columns.ts';

/** 帶小數的數字是文字，見 decimal.ts。 */
export type Value = string | number | boolean | null | { [key: string]: unknown };
export type Values<T extends TableName> = Partial<Record<ColumnName<T>, Value>>;

/** 待確認：欄位 → 原本的內容與原因。 */
export type Review = Record<string, { raw: unknown; reason: string; resolved_at?: string }>;

export type Row<T extends TableName> = Record<ColumnName<T>, Value> & { id: number; imported: boolean; review: Review | null };
export type Tables = { [T in TableName]: Row<T>[] };

/** 收集每張表的列：編號從 1 編起，沒給的欄位補成 null。 */
export class Dataset {
  readonly tables = Object.fromEntries(TABLE_NAMES.map((name) => [name, []])) as unknown as Tables;
  #skipped = new Map<TableName, number>();

  add<T extends TableName>(table: T, values: Values<T>, origin: { imported: boolean; review: Review | null } = { imported: false, review: null }): Row<T> {
    const id = this.tables[table].length + (this.#skipped.get(table) ?? 0) + 1;
    const blank = Object.fromEntries(COLUMNS[table].map((column) => [column, null]));
    const row = { id, imported: origin.imported, review: origin.review, ...blank, ...values } as Row<T>;
    (this.tables[table] as Row<T>[]).push(row);
    return row;
  }

  /** 用掉一個編號但不留資料：這一筆後來刪掉了。 */
  skipId(table: TableName): number {
    const skipped = (this.#skipped.get(table) ?? 0) + 1;
    this.#skipped.set(table, skipped);
    return this.tables[table].length + skipped;
  }
}
