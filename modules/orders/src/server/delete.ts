// 刪處方、刪就診、更正病人會用到的：連到哪幾次別的就診、哪些要刪、哪些要留。費用由批價的模組先刪，順序見主程式的 visit-flow.ts。
import { ChangedError, type DatabaseTransaction, type Day, deleteRow, updateRow } from '@clinova/database';
import type { NotNull } from 'kysely';
import { type RecordIds, withNone } from './links.ts';
import type { OrdersTables } from './tables.ts';

/** 整次就診，或只是其中一項處方。 */
export interface VisitPart {
  visitId: string;
  orderItemId?: string;
}

export interface OtherVisit {
  visit_id: string;
  visit_date: Day;
  /** 那次就診已經刪掉了，只剩調劑紀錄。 */
  is_deleted: boolean;
}

/** 別次就診做過、領過，或用到這裡的處方、處方箋、療程；照日期排，一次就診一筆。
 *  direction 是 both 時，也列出這次就診做的、領的、用到的是哪幾次開的。 */
export async function otherVisits(trx: DatabaseTransaction, { visitId, orderItemId }: VisitPart, direction: 'later' | 'both' = 'later'): Promise<OtherVisit[]> {
  const orders = trx.withTables<OrdersTables>();
  const items = await orders.selectFrom('orders.order_item').select(['id', 'prescription_id']).where('visit_id', '=', visitId).$if(orderItemId !== undefined, (query) => query.where('id', '=', orderItemId!)).execute();
  const itemIds = withNone(items.map(({ id }) => id));
  // 只刪一項處方時，處方箋與療程都還在，不用看；轉入的調劑只寫了處方箋的，可能領的就是這一項，要算。
  const itemSheets = withNone(items.flatMap(({ prescription_id }) => prescription_id ?? []));
  const [prescriptions, courses] = orderItemId !== undefined ? [[], []] : [
    await orders.selectFrom('orders.prescription').select('id').where('visit_id', '=', visitId).execute(),
    await orders.selectFrom('orders.course').select('id').where('visit_id', '=', visitId).execute(),
  ];
  const found = [
    ...await orders.selectFrom('orders.execution').select(['visit_id as id', 'visit_date', 'visit_id']).where('order_item_id', 'in', itemIds).execute(),
    ...await orders.selectFrom('orders.dispensing').select(['visit_ref as id', 'visit_date', 'visit_id'])
      .where((where) => where.or([where('order_item_id', 'in', itemIds), where.and([where('order_item_id', 'is', null), where('prescription_id', 'in', itemSheets)]), where('prescription_id', 'in', withNone(prescriptions.map(({ id }) => id)))])).execute(),
    ...await orders.selectFrom('orders.order_item').select(['visit_id as id', 'visit_date', 'visit_id']).where('course_id', 'in', withNone(courses.map(({ id }) => id))).execute(),
  ];
  if (direction === 'both') {
    found.push(
      ...await orders.selectFrom('orders.order_item').select(['visit_id as id', 'visit_date', 'visit_id']).where((where) => where.or([
        where('id', 'in', where.selectFrom('orders.execution').select('order_item_id').where('visit_id', '=', visitId)),
        where('id', 'in', where.selectFrom('orders.dispensing').select('order_item_id').where('visit_id', '=', visitId).$narrowType<{ order_item_id: NotNull }>()),
      ])).execute(),
      ...await orders.selectFrom('orders.prescription').select(['visit_id as id', 'visit_date', 'visit_id'])
        .where('id', 'in', (where) => where.selectFrom('orders.dispensing').select('prescription_id').where('visit_id', '=', visitId).$narrowType<{ prescription_id: NotNull }>()).execute(),
      ...await orders.selectFrom('orders.course').select(['visit_id as id', 'visit_date', 'visit_id'])
        .where('id', 'in', (where) => where.selectFrom('orders.order_item').select('course_id').where('visit_id', '=', visitId).$narrowType<{ course_id: NotNull }>()).execute(),
    );
  }
  const others = new Map(found.filter(({ id }) => id !== visitId).map(({ id, visit_date, visit_id }) => [id, { visit_id: id, visit_date, is_deleted: visit_id === null }]));
  return [...others.values()].sort((a, b) => a.visit_date.localeCompare(b.visit_date) || Number(a.visit_id) - Number(b.visit_id));
}

/** 刪一項處方：它的執行、還沒領的調劑一起刪；領過的留著，只清掉連結。別次就診做過或領過的，由資料庫擋。費用要先刪。 */
export async function deleteItem(trx: DatabaseTransaction, visitId: string, item: { id: string; version: number }): Promise<void> {
  const orders = trx.withTables<OrdersTables>();
  // 呼叫端占住的是這次就診，不能拿來刪別次就診的處方。
  if (!await orders.selectFrom('orders.order_item').select('id').where('id', '=', item.id).where('visit_id', '=', visitId).executeTakeFirst()) throw new ChangedError();
  // 只動這次就診的：別次的留著，下面刪處方時資料庫就會擋。
  for (const execution of await orders.selectFrom('orders.execution').select(['id', 'version']).where('order_item_id', '=', item.id).where('visit_id', '=', visitId).execute()) await deleteRow(orders, 'orders.execution', execution);
  await clearDispensings(trx, visitId, { itemId: item.id });
  await deleteRow(orders, 'orders.order_item', item);
}

/** 刪掉一次就診的處方、執行、處方箋、療程與還沒領的調劑；領過的留著，自己記得是誰的。費用要先刪。 */
export async function deleteVisitOrders(trx: DatabaseTransaction, visitId: string): Promise<void> {
  const orders = trx.withTables<OrdersTables>();
  await clearDispensings(trx, visitId);
  for (const table of ['orders.execution', 'orders.order_item', 'orders.prescription', 'orders.course'] as const) {
    for (const row of await orders.selectFrom(table).select(['id', 'version']).where('visit_id', '=', visitId).execute()) await deleteRow(orders, table, row);
  }
}

/** 處理這次就診領的藥。給 itemId 就只看那一項，就診還在；沒給就是整次就診要刪。 */
async function clearDispensings(trx: DatabaseTransaction, visitId: string, { itemId }: { itemId?: string } = {}): Promise<void> {
  const orders = trx.withTables<OrdersTables>();
  const mine = new Set((await orders.selectFrom('orders.order_item').select('id').where('visit_id', '=', visitId).execute()).map(({ id }) => id));
  const sheets = new Set((await orders.selectFrom('orders.prescription').select('id').where('visit_id', '=', visitId).execute()).map(({ id }) => id));
  const dispensings = await orders.selectFrom('orders.dispensing').select(['id', 'version', 'order_item_id', 'prescription_id', 'dispensed_on', 'review'])
    .where('visit_id', '=', visitId).$if(itemId !== undefined, (query) => query.where('order_item_id', '=', itemId!)).execute();
  for (const { dispensed_on, review, order_item_id, prescription_id, ...row } of dispensings) {
    // 日期待確認的可能已經發了，不能當成還沒領。
    const isTaken = dispensed_on !== null || (review?.dispensed_on !== undefined && review.dispensed_on.resolved_at === undefined);
    if (!isTaken) await deleteRow(orders, 'orders.dispensing', row);
    else if (itemId !== undefined) await updateRow(orders, 'orders.dispensing', row, { order_item_id: null });
    else {
      await updateRow(orders, 'orders.dispensing', row, {
        visit_id: null,
        order_item_id: order_item_id !== null && mine.has(order_item_id) ? null : order_item_id,
        prescription_id: prescription_id !== null && sheets.has(prescription_id) ? null : prescription_id,
      });
    }
  }
}

/** 一項處方連著的紀錄：費用可能連到其中任何一筆。 */
export async function recordsOf(trx: DatabaseTransaction, orderItemId: string): Promise<RecordIds> {
  const orders = trx.withTables<OrdersTables>();
  const ids = async (table: 'orders.execution' | 'orders.dispensing') => (await orders.selectFrom(table).select('id').where('order_item_id', '=', orderItemId).execute()).map(({ id }) => id);
  return { order_items: [orderItemId], executions: await ids('orders.execution'), dispensings: await ids('orders.dispensing') };
}
