// 來源的列與對照的存取：只碰自己的三張表。要怎麼決定寫在主程式的 import-rows.ts。
import { type Database, type DatabaseTransaction, deleteRow, updateRow } from '@clinova/database';
import { sql } from 'kysely';
import type { ImportsTables } from './tables.ts';

export type RowState = ImportsTables['imports.source_row']['state'];
export type LinkState = 'ok' | 'conflict' | 'deleted_here' | 'deleted_here_changed';
type Json = Record<string, unknown>;

/** 記下的一條對照。base 是上次換好的內容；# 開頭的是轉入程式自己記的，不是欄位。 */
export interface KnownLink {
  id: string;
  version: number;
  source_row_id: string;
  target_table: string;
  part: string;
  target_id: string;
  base: Json;
  state: LinkState;
}

/** 記下的一列來源，和它對到的每一筆。 */
export interface KnownRow {
  id: string;
  version: number;
  source_table: string;
  source_key: string;
  raw: Json;
  state: RowState;
  reason: string | null;
  unresolved: Json | null;
  missing_since: Date | null;
  last_run_id: string;
  links: KnownLink[];
}

export type RowValues = Pick<KnownRow, 'raw' | 'state' | 'reason' | 'unresolved'>;

const tables = (db: DatabaseTransaction | Database) => (db as DatabaseTransaction).withTables<ImportsTables>();
const LINK = ['id', 'version', 'source_row_id', 'target_table', 'part', 'target_id', 'base', 'state'] as const;

/** 同時只能轉一輪：拿著這把鎖做完整件事。拿不到就回 undefined。鎖跟著連線，程式中途死掉會自己放開。 */
export function withImportLock<Result>(db: Database, work: () => Promise<Result>): Promise<Result | undefined> {
  return db.connection().execute(async (connection) => {
    const { rows } = await sql<{ locked: boolean }>`select pg_try_advisory_lock(hashtextextended('imports.run', 0)) as locked`.execute(connection);
    if (!rows[0]!.locked) return undefined;
    try {
      return await work();
    } finally {
      await sql`select pg_advisory_unlock(hashtextextended('imports.run', 0))`.execute(connection);
    }
  });
}

export async function startRun(trx: DatabaseTransaction, source: string): Promise<string> {
  return (await tables(trx).insertInto('imports.run').values({ source }).returning('id').executeTakeFirstOrThrow()).id;
}

/** 記下這一輪的筆數；做完了才有完成的時間。 */
export async function endRun(trx: DatabaseTransaction, id: string, counts: Json, isFinished: boolean): Promise<void> {
  const run = await tables(trx).selectFrom('imports.run').select(['id', 'version']).where('id', '=', id).executeTakeFirstOrThrow();
  await updateRow(tables(trx), 'imports.run', run, { counts: JSON.stringify(counts), ...(isFinished && { finished_at: new Date() }) } as never);
}

/** 每張來源的表，記下來而且還在的有幾列。 */
export async function presentCounts(db: Database, source: string): Promise<Map<string, number>> {
  const rows = await tables(db).selectFrom('imports.source_row').where('source', '=', source).where('missing_since', 'is', null).groupBy('source_table')
    .select(['source_table', sql<number>`count(*)::int`.as('count')]).execute();
  return new Map(rows.map(({ source_table, count }) => [source_table, count]));
}

export const rowKey = (table: string, key: string) => JSON.stringify([table, key]);

/** 照來源的表與編號讀出記下的列。 */
export async function loadRows(db: DatabaseTransaction, source: string, keys: { table: string; key: string }[]): Promise<Map<string, KnownRow>> {
  const found = new Map<string, KnownRow>();
  if (!keys.length) return found;
  const wanted = JSON.stringify(keys.map(({ table, key }) => ({ table, key })));
  const { rows } = await sql<Omit<KnownRow, 'links'>>`
    select r.id, r.version, r.source_table, r.source_key, r.raw, r.state, r.reason, r.unresolved, r.missing_since, r.last_run_id
    from jsonb_to_recordset(${wanted}::jsonb) as wanted ("table" text, key text)
    join imports.source_row r on r.source = ${source} and r.source_table = wanted."table" and r.source_key = wanted.key`.execute(db);
  const byId = new Map(rows.map((row) => [row.id, { ...row, links: [] as KnownLink[] }]));
  for (const row of byId.values()) found.set(rowKey(row.source_table, row.source_key), row);
  if (byId.size) {
    const links = await tables(db).selectFrom('imports.link').select(LINK).where('source_row_id', 'in', [...byId.keys()]).orderBy('id').execute();
    for (const link of links) byId.get(link.source_row_id)!.links.push({ ...link, base: link.base ?? {} });
  }
  return found;
}

/** 一次加好幾列，照給的順序回傳。 */
export async function addRows(trx: DatabaseTransaction, run: string, source: string, rows: { table: string; key: string; values: RowValues }[]): Promise<KnownRow[]> {
  if (!rows.length) return [];
  const saved = await tables(trx).insertInto('imports.source_row').values(rows.map(({ table, key, values }) => ({
    source, source_table: table, source_key: key, last_run_id: run, state: values.state, reason: values.reason, raw: JSON.stringify(values.raw), unresolved: values.unresolved && JSON.stringify(values.unresolved),
  })) as never).returning(['id', 'version', 'source_table', 'source_key']).execute();
  const byKey = new Map(saved.map((row) => [rowKey(row.source_table, row.source_key), row]));
  return rows.map(({ table, key, values }) => ({ ...byKey.get(rowKey(table, key))!, ...values, missing_since: null, last_run_id: run, links: [] }));
}

export async function changeRow(trx: DatabaseTransaction, run: string, row: KnownRow, values: RowValues): Promise<void> {
  await updateRow(tables(trx), 'imports.source_row', row, {
    last_run_id: run, missing_since: null, state: values.state, reason: values.reason, raw: JSON.stringify(values.raw), unresolved: values.unresolved && JSON.stringify(values.unresolved),
  } as never);
}

/** 這一輪讀到、內容沒變的：只記輪次。 */
export async function markRead(trx: DatabaseTransaction, run: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await tables(trx).updateTable('imports.source_row').set({ last_run_id: run }).where('id', 'in', ids).execute(); // version-ok: 只有轉入程式會改這張表，而且拿著鎖；只動輪次
}

/** 一次加好幾條對照；編號與版本填回同一個物件。 */
export async function addLinks(trx: DatabaseTransaction, links: KnownLink[]): Promise<void> {
  if (!links.length) return;
  const values = links.map(({ source_row_id, target_table, part, target_id, base }) => ({ source_row_id, target_table, part, target_id, base: JSON.stringify(base), origin: 'created' as const }));
  const saved = await tables(trx).insertInto('imports.link').values(values as never).returning(['id', 'version', 'source_row_id', 'target_table', 'part']).execute();
  const byPart = new Map(saved.map((row) => [JSON.stringify([row.source_row_id, row.target_table, row.part]), row]));
  for (const link of links) Object.assign(link, byPart.get(JSON.stringify([link.source_row_id, link.target_table, link.part])));
}

/** 改對照，手上那一份跟著變成新的。 */
export async function changeLink(trx: DatabaseTransaction, link: KnownLink, changes: { base?: Json; state?: LinkState; part?: string }): Promise<void> {
  link.version = await updateRow(tables(trx), 'imports.link', link, { ...changes, ...(changes.base && { base: JSON.stringify(changes.base) }) } as never);
  Object.assign(link, changes);
}

export const dropLink = (trx: DatabaseTransaction, link: KnownLink) => deleteRow(tables(trx), 'imports.link', link);

/** 這幾列裡，來源已經不見的。 */
async function missingRows(trx: DatabaseTransaction, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  return new Set((await tables(trx).selectFrom('imports.source_row').select('id').where('id', 'in', ids).where('missing_since', 'is not', null).execute()).map(({ id }) => id));
}

export async function linkById(trx: DatabaseTransaction, id: string): Promise<{ link: KnownLink; siblings: KnownLink[]; isMissing: boolean } | undefined> {
  const link = await tables(trx).selectFrom('imports.link').select(LINK).where('id', '=', id).executeTakeFirst();
  if (!link) return undefined;
  const siblings = await tables(trx).selectFrom('imports.link').select(LINK).where('source_row_id', '=', link.source_row_id).orderBy('id').execute();
  const all = siblings.map((row) => ({ ...row, base: row.base ?? {} }));
  return { link: all.find((row) => row.id === id)!, siblings: all, isMissing: (await missingRows(trx, [link.source_row_id])).size > 0 };
}

/** 這些目標裡，哪些有對照（不管哪一個來源）。 */
export async function linkedTargets(trx: DatabaseTransaction, table: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await tables(trx).selectFrom('imports.link').select('target_id').where('target_table', '=', table).where('target_id', 'in', ids).execute();
  return new Set(rows.map(({ target_id }) => target_id));
}

/** 記下來、這一輪卻沒讀到的，每張表幾列。 */
export async function unreadCounts(db: Database, source: string, run: string): Promise<Map<string, number>> {
  const rows = await tables(db).selectFrom('imports.source_row').where('source', '=', source).where('missing_since', 'is', null).where('last_run_id', '<>', run).groupBy('source_table')
    .select(['source_table', sql<number>`count(*)::int`.as('count')]).execute();
  return new Map(rows.map(({ source_table, count }) => [source_table, count]));
}

export async function markMissing(trx: DatabaseTransaction, source: string, run: string): Promise<void> {
  await tables(trx).updateTable('imports.source_row').set({ missing_since: new Date() }).where('source', '=', source).where('missing_since', 'is', null).where('last_run_id', '<>', run).execute(); // version-ok: 只有轉入程式會改這張表，而且拿著鎖
}

/** 對照用到的每一張表。 */
export async function targetTables(db: Database, source: string): Promise<string[]> {
  const { rows } = await sql<{ target_table: string }>`select distinct target_table from imports.link join imports.source_row r on r.id = source_row_id where r.source = ${source} order by 1`.execute(db);
  return rows.map(({ target_table }) => target_table);
}

/** 對照指到的那一筆已經不在、又還沒標記的。table 要先確認是轉入可以寫的表。 */
export async function goneLinks(db: Database | DatabaseTransaction, source: string, table: string): Promise<KnownLink[]> {
  const { rows } = await sql<KnownLink>`
    select l.id, l.version, l.source_row_id, l.target_table, l.part, l.target_id, coalesce(l.base, '{}') as base, l.state from imports.link l join imports.source_row r on r.id = l.source_row_id
    where r.source = ${source} and l.target_table = ${table} and l.state in ('ok', 'conflict') and not exists (select from ${sql.table(table)} t where t.id = l.target_id) order by l.id`.execute(db);
  return rows;
}

/** 沒送過、由這邊的程式自己填的：排第幾個、完診時間。有送過才比。 */
export const FILLED_HERE = ['seq', 'completed_at'];

/** 這邊改過的有幾筆：和上次換好的內容不同，包括人填了來源沒送的欄位。連到別筆的欄位不比；skipped 是跟著別處變的欄位。 */
export async function changedHere(db: Database, source: string, table: string, skipped: readonly string[]): Promise<number> {
  const { rows } = await sql<{ count: number }>`
    select count(*)::int as count from imports.link l join imports.source_row r on r.id = l.source_row_id join ${sql.table(table)} t on t.id = l.target_id
    cross join lateral (select to_jsonb(t) as ours, to_jsonb(jsonb_populate_record(null::${sql.table(table)}, l.base - 'review')) as base) both_sides
    where r.source = ${source} and l.target_table = ${table}
      and exists (select from jsonb_object_keys(ours) as key where key <> all(${skipped}::text[]) and not jsonb_exists(coalesce(l.base -> '#refs', '{}'), key) and ours -> key is distinct from both_sides.base -> key
        and (jsonb_exists(l.base, key) or not (key = any(${FILLED_HERE}::text[]) or ours -> key = 'null')))`.execute(db);
  return rows[0]!.count;
}

export async function linkStates(db: Database, source: string): Promise<Record<string, number>> {
  const { rows } = await sql<{ state: string; count: number }>`select l.state, count(*)::int as count from imports.link l join imports.source_row r on r.id = l.source_row_id where r.source = ${source} group by l.state`.execute(db);
  return Object.fromEntries(rows.map(({ state, count }) => [state, count]));
}

/** 等人決定的一件：一條對照，或掛號那一條底下的一整組（set 是組的名稱，編號是「對照:組」）。 */
export interface Waiting {
  id: string;
  target_table: string;
  part: string;
  set: string | null;
  state: string;
}

/** 兩邊都改過、等人決定的，和這邊刪掉後來源又改過的。只給編號與表名。跟著整組一起決定的不另外列。 */
export async function waitingLinks(db: Database, source: string, limit: number): Promise<{ count: number; list: Waiting[] }> {
  const { rows } = await sql<Waiting & { count: number }>`
    with mine as (select l.*, r.missing_since from imports.link l join imports.source_row r on r.id = l.source_row_id where r.source = ${source}),
    waiting as (
      select id as link_id, id::text as id, target_table, part, null as set, state from mine where state in ('conflict', 'deleted_here_changed') and (missing_since is not null or not jsonb_exists(coalesce(base, '{}'), '#with'))
      union all
      select id, id || ':' || name, target_table, part, name, 'conflict' from mine, jsonb_each(base -> '#sets') as each_set (name, content) where state in ('ok', 'conflict') and jsonb_exists(content, 'theirs') and not jsonb_exists(base, '#changed'))
    select id, target_table, part, set, state, count(*) over ()::int as count from waiting order by link_id, set nulls first limit ${limit}`.execute(db);
  return { count: rows[0]?.count ?? 0, list: rows.map(({ count: _count, ...row }) => row) };
}

/** 整組不動時跟著不動的那幾條。with 是「掛號的對照:組」。 */
export async function linksWith(trx: DatabaseTransaction, id: string): Promise<{ link: KnownLink; isMissing: boolean }[]> {
  const rows = await tables(trx).selectFrom('imports.link').select(LINK).where('state', '=', 'conflict').where(sql<boolean>`base ->> '#with' = ${id}`).orderBy('id').execute();
  const missing = await missingRows(trx, rows.map(({ source_row_id }) => source_row_id));
  return rows.map((row) => ({ link: { ...row, base: row.base ?? {} }, isMissing: missing.has(row.source_row_id) }));
}

/** 最近做完的那一輪記下的筆數。 */
export async function lastCounts(db: Database, source: string): Promise<Json | undefined> {
  return (await tables(db).selectFrom('imports.run').select('counts').where('source', '=', source).where('finished_at', 'is not', null).orderBy('id', 'desc').executeTakeFirst())?.counts;
}

/** 沒有轉好的列，每張表、每種原因各幾列。 */
export function reasonCounts(db: Database, source: string): Promise<{ source_table: string; state: RowState; reason: string | null; count: number }[]> {
  return tables(db).selectFrom('imports.source_row').where('source', '=', source).where('missing_since', 'is', null).where('state', '<>', 'linked').groupBy(['source_table', 'state', 'reason'])
    .select(['source_table', 'state', 'reason', sql<number>`count(*)::int`.as('count')]).orderBy('source_table').orderBy('state').orderBy('reason').execute();
}
