export { deleteItem, deleteVisitOrders, type OtherVisit, otherVisits, recordsOf, type VisitPart } from './delete.ts';
export { type LinkCheck, checkLinks, type RecordIds } from './links.ts';
export type { OrdersTables } from './tables.ts';

/** 轉入可以寫的表，和從就診抄過來的欄位（docs/tasks/import-rows.md）。 */
const SAME = ['visit_id', 'patient_id', 'payer', 'visit_date'] as const;
export const IMPORT_TABLES = {
  'orders.prescription': SAME, 'orders.course': SAME, 'orders.order_item': SAME, 'orders.execution': SAME, 'orders.dispensing': [...SAME, 'visit_ref'],
  'orders.item_set': [], 'orders.item_set_line': [],
} as const;
export const ITEM_SET_LINE = 'orders.item_set_line';
