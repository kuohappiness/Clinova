import { type Database, type DatabaseTransaction, deleteRow, updateRow } from '@clinova/database';
import { type SqlBool, sql } from 'kysely';
import type { BillingTables } from './tables.ts';

export type { BillingTables };

/** 費用可以連到的三種紀錄，各自的編號。 */
export interface LinkedTo {
  order_items: string[];
  executions: string[];
  dispensings: string[];
}

const linkedTo = ({ order_items, executions, dispensings }: LinkedTo) =>
  sql<SqlBool>`(order_item_id = any (${order_items}::bigint[]) or execution_id = any (${executions}::bigint[]) or dispensing_id = any (${dispensings}::bigint[]))`;

/** 連到這些自費紀錄的健保點數，一筆一句：都是掛錯了。 */
export async function nhiPointsOn(trx: DatabaseTransaction, records: LinkedTo): Promise<string[]> {
  const rows = await trx.withTables<BillingTables>().selectFrom('billing.charge').select(['id', 'order_item_id', 'execution_id', 'dispensing_id']).where('kind', '=', 'nhi_points').where(linkedTo(records)).orderBy('id').execute();
  return rows.map(({ id, order_item_id, execution_id, dispensing_id }) => `費用 ${id} 是健保點數，卻連到自費的${order_item_id ? `處方 ${order_item_id}` : execution_id ? `執行 ${execution_id}` : `調劑 ${dispensing_id}`}`);
}

/** 刪掉連到這些紀錄的費用。 */
export async function deleteChargesOn(trx: DatabaseTransaction, records: LinkedTo): Promise<void> {
  const billing = trx.withTables<BillingTables>();
  for (const row of await billing.selectFrom('billing.charge').select(['id', 'version']).where(linkedTo(records)).execute()) await deleteRow(billing, 'billing.charge', row);
}

/** 就診要刪掉了：費用一起刪；收過的錢留著，自己記得是誰的，之後列在 pendingPayments。 */
export async function leaveVisit(trx: DatabaseTransaction, visitId: string): Promise<void> {
  const billing = trx.withTables<BillingTables>();
  for (const row of await billing.selectFrom('billing.charge').select(['id', 'version']).where('visit_id', '=', visitId).execute()) await deleteRow(billing, 'billing.charge', row);
  // 櫃台剛好在改同一筆收款時等它存完，不讓整個刪除失敗：這裡只清連結，不動金額。
  for (const row of await billing.selectFrom('billing.payment').select(['id', 'version']).where('visit_id', '=', visitId).forUpdate().execute()) await updateRow(billing, 'billing.payment', row, { visit_id: null });
}

export interface Balance {
  /** 還欠多少：部分負擔＋自費－減免－收費－還欠款。負的是多收了。 */
  amount: string;
  /** 有費用的種類或金額、收款的金額還沒確認：amount 只算得出來的部分，不能當真。 */
  uncertain: boolean;
}

/** 這一欄有待確認、還沒處理完。空白的種類與金額一定標了待確認，由資料庫保證。 */
const isPending = (column: string) => sql`coalesce(review ? ${column}::text and not review -> ${column}::text ? 'resolved_at', false)`;

/** 每次就診各欠多少，一次就診一筆。健保點數、政府代付、押金都不算；就診刪掉後留下的收款不會拿來抵。 */
export async function visitBalances(db: Database | DatabaseTransaction, visitIds: string[]): Promise<Map<string, Balance>> {
  const { rows } = await sql<Balance & { visit_id: string }>`
    select visit_id, trim_scale(coalesce(charge.total, 0) - coalesce(payment.total, 0))::text as amount, coalesce(charge.uncertain, false) or coalesce(payment.uncertain, false) as uncertain
    from (select distinct unnest(${visitIds}::bigint[]) as visit_id) visit
    left join (
      select visit_id, sum(case when kind = 'discount' then -amount when kind in ('copay', 'self') then amount end) as total,
        bool_or(${isPending('kind')} or (kind in ('copay', 'self', 'discount') and ${isPending('amount')})) as uncertain
      from billing.charge where visit_id = any (${visitIds}::bigint[]) group by visit_id
    ) charge using (visit_id)
    left join (
      select visit_id, sum(amount) as total, bool_or(${isPending('amount')}) as uncertain
      from billing.payment where visit_id = any (${visitIds}::bigint[]) and kind in ('charge', 'debt') group by visit_id
    ) payment using (visit_id)`.execute(db);
  return new Map(rows.map(({ visit_id, ...balance }) => [visit_id, balance]));
}

/** 就診刪掉後留下的收款：等人決定要退還是怎麼處理，不算進任何一次就診的欠款。已經退還的押金不用再處理，不列。 */
export function pendingPayments(db: Database | DatabaseTransaction) {
  return db.withTables<BillingTables>().selectFrom('billing.payment')
    .select(['id', 'version', 'visit_ref', 'patient_id', 'payer', 'visit_date', 'kind', 'amount', 'method', 'paid_on', 'refunded_on']).where('visit_id', 'is', null).where('refunded_on', 'is', null).orderBy('visit_date').orderBy('id').execute();
}

/** 轉入可以寫的表，和從就診抄過來的欄位（docs/tasks/import-rows.md）。 */
const SAME = ['visit_id', 'patient_id', 'payer', 'visit_date'] as const;
export const IMPORT_TABLES = { 'billing.charge': SAME, 'billing.payment': [...SAME, 'visit_ref'] } as const;
