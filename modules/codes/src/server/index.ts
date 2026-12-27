export { FileProblem } from './csv.ts';
export { importCodeFile, type ImportOptions, type ImportReport } from './import.ts';
export { nhiPriceOn, type NhiPrice } from './lookup.ts';
export { type SourceName, SOURCES } from './sources.ts';
export type { CodesTables } from './tables.ts';

/** 轉入可以寫的表，和從就診抄過來的欄位（docs/tasks/import-rows.md）。 */
export const IMPORT_TABLES = { 'codes.local_item': [] } as const;
