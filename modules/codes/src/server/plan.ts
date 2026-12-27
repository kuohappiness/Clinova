import { isDeepStrictEqual } from 'node:util';
import { asDay, type Day } from '@clinova/database';
import type { Segment } from './sources.ts';

/** 資料庫裡已經有的一段。 */
export interface Stored extends Segment {
  /** 這一段記著的官方檔是哪一天的；從舊系統補的是空白。 */
  seen: Day | null;
  id: string;
  version: number;
}

export interface Change {
  stored: Stored;
  changes: Record<string, unknown>;
}

/** 一個代碼要做的事；conflict 是期間接不起來，這個代碼一段都不動。 */
export interface CodePlan {
  add: Segment[];
  /** 檔裡沒有、要讓出期間的，先改。 */
  adjust: Change[];
  update: Change[];
  unchanged: number;
  /** 內容沒變，但要改記成來自這個檔（file_id）：第一次在生效之後看到，或舊系統補的由官方證實。 */
  confirm: Stored[];
  /** 給人看的：補上最後一天的、填起日的、官方更正的、還有效卻不在檔裡的。 */
  ended: string[];
  /** 也補上了最後一天，但從來沒有在它生效之後的檔裡看到過：官方可能是改期或取消，不是換價。 */
  unconfirmed: string[];
  started: string[];
  corrected: string[];
  missing: string[];
}

export interface FileFacts {
  /** 檔裡是不是含以前的每一段。 */
  complete: boolean;
  /** 官方標示的日期。 */
  date: Day;
}

const shift = (day: Day, days: number): Day => {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + days);
  return asDay(date.toISOString().slice(0, 10));
};
// 空白的起日比什麼都早，空白的迄日比什麼都晚。
const from = (segment: { valid_from: Day | null }) => segment.valid_from ?? '';
const to = (segment: { valid_to: Day | null }) => segment.valid_to ?? '9999';
export const periodOf = (segment: { valid_from: Day | null; valid_to: Day | null }) => `${segment.valid_from ?? '不知道'}～${segment.valid_to ?? '還有效'}`;
/** 那一天還有效，或還沒生效。 */
export const isOpen = (segment: { valid_to: Day | null }, date: Day) => to(segment) >= date;
const priceOf = (segment: Segment) => segment.values.price as string | null;
/** 5.3 和 5.30 是同一個價格。 */
const plain = (price: string) => (price.includes('.') ? price.replace(/\.?0+$/, '') : price);
const samePrice = (a: string | null, b: string | null) => a === b || (a !== null && b !== null && plain(a) === plain(b));

/** 第一組重疊的兩段。 */
export function findOverlap<T extends { valid_from: Day | null; valid_to: Day | null }>(segments: T[]): [T, T] | undefined {
  const sorted = segments.toSorted((a, b) => (from(a) < from(b) ? -1 : from(a) > from(b) ? 1 : 0));
  for (let i = 1; i < sorted.length; i += 1) if (from(sorted[i]!) <= to(sorted[i - 1]!)) return [sorted[i - 1]!, sorted[i]!];
  return undefined;
}

/** 比對同一個代碼：檔裡的（彼此不重疊）和資料庫裡的。 */
export function planCode(stored: Stored[], incoming: Segment[], { complete, date }: FileFacts): CodePlan | { conflict: string } {
  const plan: CodePlan = { add: [], adjust: [], update: [], unchanged: 0, confirm: [], ended: [], unconfirmed: [], started: [], corrected: [], missing: [] };
  const current = stored.map((row) => ({ row, valid_from: row.valid_from, valid_to: row.valid_to }));

  // 原本不知道從哪天開始，檔裡有更早就結束的：從那一段的隔天開始。
  const noStart = current.find(({ valid_from }) => !valid_from);
  if (noStart && incoming.every(({ valid_from }) => valid_from)) {
    const earlier = incoming.map(({ valid_to }) => valid_to).filter((end) => end !== null && end < to(noStart)).sort().at(-1);
    if (earlier) {
      noStart.valid_from = shift(earlier, 1);
      plan.started.push(`${noStart.row.code} ${periodOf(noStart.row)}：起日填成 ${noStart.valid_from}`);
    }
  }

  const matched = new Map(incoming.map((segment) => [segment, current.find(({ valid_from }) => valid_from === segment.valid_from)]));
  const kept = current.filter((item) => ![...matched.values()].includes(item));
  const gone = complete && kept.find(({ row }) => row.seen);
  if (gone) return { conflict: `匯入過的 ${periodOf(gone.row)} 不在檔裡了，官方可能改期或取消，要由人決定` };
  for (const item of kept) {
    // 檔裡有更晚的一段，而且一路接到這一段結束之後：在它的前一天結束。接不滿的不動，下面會查出重疊。
    const next = incoming.map(({ valid_from }) => valid_from).filter((start) => start !== null && start > from(item) && start <= to(item)).sort()[0];
    if (next && incoming.some((segment) => to(segment) >= to(item))) {
      item.valid_to = shift(next, -1);
      const wasFuture = item.row.seen && from(item) > item.row.seen;
      (wasFuture ? plan.unconfirmed : plan.ended).push(`${item.row.code} ${periodOf(item.row)}：最後一天補成 ${item.valid_to}`);
    } else if (isOpen(item, date)) plan.missing.push(`${item.row.code} ${periodOf(item)}`);
  }
  const overlap = findOverlap([...kept, ...incoming]);
  if (overlap) return { conflict: `和資料庫裡的期間重疊，要由人決定：${overlap.map(periodOf).join('、')}` };

  for (const item of kept) {
    const changes = { ...(item.valid_from !== item.row.valid_from && { valid_from: item.valid_from }), ...(item.valid_to !== item.row.valid_to && { valid_to: item.valid_to }) };
    if (Object.keys(changes).length) plan.adjust.push({ stored: item.row, changes });
  }
  for (const [segment, item] of matched) {
    if (!item) {
      plan.add.push(segment);
      continue;
    }
    const { row } = item;
    const changes: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(segment.values)) {
      const same = name === 'price' ? samePrice(priceOf(row), priceOf(segment)) : isDeepStrictEqual(row.values[name], value);
      if (!same) changes[name] = value;
    }
    if (segment.valid_from !== row.valid_from) changes.valid_from = segment.valid_from;
    if (segment.valid_to !== row.valid_to) changes.valid_to = segment.valid_to;
    if (!Object.keys(changes).length) {
      plan.unchanged += 1;
      if (!row.seen || (from(row) > row.seen && from(row) <= date)) plan.confirm.push(row);
      continue;
    }
    plan.update.push({ stored: row, changes });
    if ('price' in changes) plan.corrected.push(`${row.code} ${periodOf(segment)}：價格 ${priceOf(row) ?? '沒寫'} 改成 ${priceOf(segment) ?? '沒寫'}`);
    if ('valid_to' in changes) (row.valid_to ? plan.corrected : plan.ended).push(`${row.code} ${periodOf(row)}：最後一天改成 ${segment.valid_to ?? '還有效'}`);
  }
  return plan;
}
