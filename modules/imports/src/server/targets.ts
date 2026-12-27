// 轉入時讀寫別的模組的表：表名跟著資料來，只收各模組在正門列出的。新增、修改、刪除都走共用的規矩。
import { type DatabaseTransaction, deleteRow, type Review, updateRow } from '@clinova/database';
import { type Kysely, sql } from 'kysely';

type Json = Record<string, unknown>;
type Loose = Record<string, { id: string; version: number } & Json>;
/** 表名是變數，型別對不出是哪一張表。 */
const loose = (trx: DatabaseTransaction) => trx as unknown as Kysely<Loose> & DatabaseTransaction;

/** 資料庫裡現在的那一筆，和拿來比的內容換成同樣的型別之後的樣子。 */
export interface Compared {
  id: string;
  version: number;
  ours: Json;
  given: Json;
}

/** 讀出這幾筆，同時把 given 換成資料庫的型別：'3' 和 3.0、日期的寫法才比得出一樣。不在的就沒有。 */
export async function compareRows(trx: DatabaseTransaction, table: string, rows: { id: string; given: Json }[]): Promise<Map<string, Compared>> {
  if (!rows.length) return new Map();
  const found = await sql<Compared>`
    select t.id, t.version, to_jsonb(t) as ours, to_jsonb(jsonb_populate_record(null::${sql.table(table)}, wanted.given)) as given
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as wanted (id bigint, given jsonb) join ${sql.table(table)} t on t.id = wanted.id
    where t.id in (${sql.join(rows.map(({ id }) => id))})`.execute(trx); // 寫明編號：不然資料庫猜不到有幾筆，會把整張表掃一遍
  return new Map(found.rows.map((row) => [row.id, row]));
}

/** 這幾筆裡，哪些還在。 */
export async function aliveIds(trx: DatabaseTransaction, table: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  return (await loose(trx).selectFrom(table).select('id').where('id', 'in', ids as never).execute()).map(({ id }) => id as string);
}

const forDatabase = ({ review, ...values }: Json) => ({ ...values, ...(review !== undefined && { review: review && JSON.stringify(review) }) });

/** 同一張表一次加好幾筆，照給的順序回傳編號。 */
export async function insertTargets(trx: DatabaseTransaction, table: string, rows: Json[]): Promise<string[]> {
  return (await loose(trx).insertInto(table).values(rows.map((values) => ({ ...forDatabase(values), imported: true })) as never).returning('id').execute()).map(({ id }) => id as string);
}

export const updateTarget = (trx: DatabaseTransaction, table: string, row: { id: string; version: number }, changes: Json) => updateRow(loose(trx) as never, table as never, row, forDatabase(changes) as never);
export const deleteTarget = (trx: DatabaseTransaction, table: string, row: { id: string; version: number }) => deleteRow(loose(trx) as never, table as never, row);

/** 同一次就診的每一筆。 */
export async function rowsOfVisit(trx: DatabaseTransaction, table: string, visitId: string): Promise<{ id: string; version: number }[]> {
  return await loose(trx).selectFrom(table).select(['id', 'version']).where('visit_id', '=', visitId as never).orderBy('id').execute() as { id: string; version: number }[];
}

/** 刪掉這一筆，資料庫會不會連別的一起刪：有沒有掛在它底下的。 */
export async function hasChildren(trx: DatabaseTransaction, table: string, id: string): Promise<boolean> {
  const { rows } = await sql<{ child: string; link: string; own: string }>`
    select format('%I.%I', n.nspname, c.relname) as child, a.attname as link, o.attname as own from pg_constraint f
    join pg_class c on c.oid = f.conrelid join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = f.conrelid and a.attnum = f.conkey[1] join pg_attribute o on o.attrelid = f.confrelid and o.attnum = f.confkey[1]
    where f.contype = 'f' and f.confdeltype = 'c' and f.confrelid = ${table}::regclass`.execute(trx);
  for (const { child, link, own } of rows) {
    if (own !== 'id') throw new Error(`${child} 不是用編號連的，看不出底下有沒有東西`);
    if ((await sql`select from ${sql.raw(child)} where ${sql.ref(link)} = ${id} limit 1`.execute(trx)).rows.length) return true;
  }
  return false;
}

/** 這次就診接下來排第幾。 */
export async function nextSeq(trx: DatabaseTransaction, table: string, column: 'visit_id' | 'set_id', owner: string): Promise<number> {
  const { rows } = await sql<{ seq: number }>`select coalesce(max(seq), 0)::int + 1 as seq from ${sql.table(table)} where ${sql.ref(column)} = ${owner}`.execute(trx);
  return rows[0]!.seq;
}

/** 還沒處理完的待確認。 */
export const unresolvedReview = (review: Review | null | undefined): Review => Object.fromEntries(Object.entries(review ?? {}).filter(([, item]) => !item.resolved_at));

/** 更新時的待確認：資料庫不准拿掉。來源後來改對了的，由程式寫上處理完的時間，查得到原本是什麼。 */
export function mergeReview(old: Review | null, next: Review): Review | null {
  const now = new Date().toISOString();
  const kept = Object.fromEntries(Object.entries(old ?? {}).map(([column, item]) => [column, item.resolved_at ? item : { ...item, resolved_at: now }]));
  const merged = { ...kept, ...next };
  return Object.keys(merged).length ? merged : null;
}
