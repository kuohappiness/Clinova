import type { Database } from '@clinova/database';
import { sql } from 'kysely';
import type { ImportsTables } from './tables.ts';

export type { ImportsTables };
export * from './store.ts';
export * from './targets.ts';

/** 來源的一張表：現在有的分成四種狀態；來源已經刪掉的（missing）另外算。 */
export interface SourceCount {
  linked: number;
  pending: number;
  later: number;
  skipped: number;
  missing: number;
  /** 轉好了，但還有欄位沒轉完的；已經算在 linked 裡。 */
  unresolved: number;
}

/** 核對轉入的筆數。整輪讀完才核對。expected 是這次從來源數到的：每張表現在有幾列。problems 是空的才算對得上。
 *  對照指到的那一筆還在不在，這裡查不到（不讀別的模組的表），由轉入程式查。 */
export async function checkCounts(db: Database, source: string, expected: Record<string, number>): Promise<{ counts: Record<string, SourceCount>; problems: string[] }> {
  const imports = db.withTables<ImportsTables>();
  const current = (state: string) => sql<number>`count(*) filter (where missing_since is null and state = ${state})::int`;
  const rows = await imports.selectFrom('imports.source_row').where('source', '=', source).groupBy('source_table').select([
    'source_table', current('linked').as('linked'), current('pending').as('pending'), current('later').as('later'), current('skipped').as('skipped'),
    sql<number>`count(*) filter (where missing_since is not null)::int`.as('missing'),
    sql<number>`count(*) filter (where missing_since is null and state = 'linked' and unresolved is not null)::int`.as('unresolved'),
    sql<number>`count(*) filter (where state = 'linked' and not exists (select from imports.link where source_row_id = source_row.id))::int`.as('unlinked'),
    sql<number>`count(*) filter (where missing_since is null and last_run_id is distinct from (select max(id) from imports.run where source = ${source}))::int`.as('unread'),
  ]).execute();

  const counts: Record<string, SourceCount> = {};
  const problems: string[] = [];
  for (const { source_table, unlinked, unread, ...count } of rows) {
    counts[source_table] = count;
    if (unlinked) problems.push(`${source_table}：${unlinked} 列標「轉好了」，卻沒有對到任何一筆`);
    if (unread) problems.push(`${source_table}：${unread} 列最近一輪沒有讀到，也沒有標來源已經找不到`);
  }
  for (const table of new Set([...Object.keys(expected), ...Object.keys(counts)])) {
    const { linked, pending, later, skipped } = counts[table] ?? { linked: 0, pending: 0, later: 0, skipped: 0 };
    const recorded = linked + pending + later + skipped;
    if (recorded !== (expected[table] ?? 0)) problems.push(`${table}：來源有 ${expected[table] ?? 0} 列，這裡記了 ${recorded} 列`);
  }
  return { counts, problems };
}
