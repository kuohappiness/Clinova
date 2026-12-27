export type { AccountsTables } from './tables.ts';

/** 轉入可以寫的表，和從就診抄過來的欄位（docs/tasks/import-rows.md）。 */
export const IMPORT_TABLES = { 'accounts.staff': [] } as const;
