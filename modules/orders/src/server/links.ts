// 一次就診存完之後，資料庫擋不到的規矩（docs/tasks/database-tables.md〈第 3 段〉「程式另外擋」）。由主程式的 saveVisit 叫用。
import type { DatabaseTransaction } from '@clinova/database';
import type { NotNull } from 'kysely';
import type { OrdersTables } from './tables.ts';

/** 費用可以連到的三種紀錄，各自的編號。 */
export interface RecordIds {
  order_items: string[];
  executions: string[];
  dispensings: string[];
}

export interface LinkCheck {
  /** 不對的地方，一項一句；沒有就是空的。 */
  problems: string[];
  /** 自費的項目和它們的執行、調劑：不能掛健保點數。 */
  selfPaid: RecordIds;
}

/** 檢查這次就診的處方、執行、調劑與療程，和它們連到的別次就診。samePerson 是這位病人合併在一起的每一份病歷。
 *  先鎖住處方、處方箋與療程再檢查：別次就診正在改可調劑次數、健保或自費、病人時，後到的等前一個存完，看得到改過的內容。 */
export async function checkLinks(trx: DatabaseTransaction, visitId: string, samePerson: string[]): Promise<LinkCheck> {
  const orders = trx.withTables<OrdersTables>();
  const items = await orders.selectFrom('orders.order_item').select(['id', 'patient_id', 'funding', 'prescription_id', 'course_id'])
    .where((where) => where.or([
      where('visit_id', '=', visitId),
      where('id', 'in', where.selectFrom('orders.execution').select('order_item_id').where('visit_id', '=', visitId)),
      where('id', 'in', where.selectFrom('orders.dispensing').select('order_item_id').where('visit_id', '=', visitId).$narrowType<{ order_item_id: NotNull }>()),
    ])).orderBy('id').forShare().execute();
  const itemIds = items.map(({ id }) => id);
  const prescriptions = await orders.selectFrom('orders.prescription').select(['id', 'patient_id', 'times'])
    .where((where) => where.or([
      where('visit_id', '=', visitId),
      where('id', 'in', withNone(items.flatMap(({ prescription_id }) => prescription_id ?? []))),
      where('id', 'in', where.selectFrom('orders.dispensing').select('prescription_id').where('visit_id', '=', visitId).$narrowType<{ prescription_id: NotNull }>()),
    ])).orderBy('id').forShare().execute();
  const courses = await orders.selectFrom('orders.course').select(['id', 'patient_id'])
    .where('id', 'in', withNone(items.flatMap(({ course_id }) => course_id ?? []))).orderBy('id').forShare().execute();
  const executions = await orders.selectFrom('orders.execution').select(['id', 'patient_id', 'order_item_id']).where('order_item_id', 'in', withNone(itemIds)).execute();
  const dispensings = await orders.selectFrom('orders.dispensing').select(['id', 'patient_id', 'visit_id', 'order_item_id', 'prescription_id', 'nth', 'imported'])
    .where((where) => where.or([
      where('visit_id', '=', visitId), // 處方與處方箋都沒寫的，只有這裡看得到
      where('order_item_id', 'in', withNone(itemIds)),
      where('prescription_id', 'in', withNone(prescriptions.map(({ id }) => id))),
    ])).execute();

  const problems: string[] = [];
  const itemOf = new Map(items.map((item) => [item.id, item]));
  const sheetOf = new Map(prescriptions.map((sheet) => [sheet.id, sheet]));
  const courseOf = new Map(courses.map((course) => [course.id, course]));
  // 一條連結一句：拆開合併之後本來就跨兩位病人的連結，和這次新連上的才分得出來。
  // 兩頭都不是這位病人的，和這次就診無關。
  const same = new Set(samePerson);
  const link = (what: string, row: { id: string; patient_id: string }, target: string, found: { id: string; patient_id: string } | undefined) => {
    if (found && same.has(row.patient_id) !== same.has(found.patient_id)) problems.push(`${what} ${row.id} 連到的${target} ${found.id} 不是同一位病人的`);
  };
  for (const row of executions) link('執行', row, '處方', itemOf.get(row.order_item_id));
  for (const row of dispensings) {
    link('調劑', row, '處方', itemOf.get(row.order_item_id ?? ''));
    link('調劑', row, '處方箋', sheetOf.get(row.prescription_id ?? ''));
  }
  for (const row of items) link('處方', row, '療程', courseOf.get(row.course_id ?? ''));

  for (const { id, visit_id, order_item_id, prescription_id, nth, imported } of dispensings) {
    // 沒寫是哪一項，就擋不到同一次領兩遍、刪掉領過的處方。刪處方時清成空白的，不是這次存檔新弄出來的。
    if (order_item_id === null && visit_id === visitId && !imported) problems.push(`調劑 ${id} 沒有寫是哪一項處方`);
    // 處方已經刪掉、又沒有處方箋的，不知道可以領幾次。
    if (order_item_id === null && prescription_id === null) continue;
    const item = order_item_id === null ? undefined : itemOf.get(order_item_id);
    const times = sheetOf.get((item ? item.prescription_id : prescription_id) ?? '')?.times ?? 1;
    if (nth > times) problems.push(`調劑 ${id}（${item ? `處方 ${item.id}` : `處方箋 ${prescription_id}`}）是第 ${nth} 次領，超過可調劑次數`);
  }
  const selfPaid = new Set(items.filter(({ funding }) => funding === 'self').map(({ id }) => id));
  const ofSelfPaid = (rows: { id: string; order_item_id: string | null }[]) => rows.filter((row) => row.order_item_id !== null && selfPaid.has(row.order_item_id)).map(({ id }) => id);
  return { problems, selfPaid: { order_items: [...selfPaid], executions: ofSelfPaid(executions), dispensings: ofSelfPaid(dispensings) } };
}

/** in 的清單不能是空的：空的時候放一個不會有的編號。 */
export const withNone = (ids: string[]) => (ids.length ? ids : ['0']);
