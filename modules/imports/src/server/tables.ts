// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u
import type { CommonColumns } from '@clinova/database';
import type { Generated } from 'kysely';

export type ImportsTables = {
  'imports.run': CommonColumns & {
    source: string; // core.line
    finished_at: Date | null;
    counts: Generated<Record<string, unknown>>;
  };
  'imports.source_row': CommonColumns & {
    source: string; // core.line
    source_table: string; // core.line
    source_key: string;
    raw: Record<string, unknown>;
    state: 'linked' | 'pending' | 'later' | 'skipped';
    reason: string | null; // core.line
    unresolved: Record<string, unknown> | null;
    last_run_id: string;
    missing_since: Date | null;
  };
  'imports.link': CommonColumns & {
    source_row_id: string;
    target_table: string;
    part: Generated<string>;
    target_id: string;
    origin: 'created' | 'paired';
    base: Record<string, unknown> | null;
    state: Generated<'ok' | 'conflict' | 'deleted_here' | 'deleted_here_changed'>;
  };
};
