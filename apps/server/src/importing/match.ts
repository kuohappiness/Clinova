// 同一個編號有好幾列時，這次的哪一列是上次的哪一列（docs/tasks/import-rows.md〈編號重複的怎麼配對〉）。純計算，不碰資料庫。
import { isDeepStrictEqual } from 'node:util';
import type { KnownRow } from '@clinova/imports/server';

type Raw = Record<string, unknown>;
export interface Matched<Row> {
  row: Row;
  key: string;
  known: KnownRow | undefined;
  /** 分不出是哪一列：沒有對照的不能轉。 */
  isAmbiguous: boolean;
}

const without = (raw: Raw, names: string[]) => Object.fromEntries(Object.entries(raw).filter(([name]) => !names.includes(name)));

/** olds 照 #第幾個 排好。isAlive：這一列對到的，這邊還有任何一筆在。 */
export function matchGroup<Row extends { key: string; raw: Raw; ordering: string[] }>(news: Row[], olds: KnownRow[], isAlive: (row: KnownRow) => boolean): Matched<Row>[] {
  const pairs = new Map<Row, KnownRow>();
  const left = new Set(olds);
  const present = olds.filter((old) => old.missing_since === null);
  // 不見的又出現：只認這邊還在的，或本來就沒轉的。人已經跟著刪掉的不認，當成新的一列。
  const missing = olds.filter((old) => old.missing_since !== null && (old.links.length === 0 || isAlive(old)));
  for (const isSame of [
    (row: Row, old: KnownRow) => isDeepStrictEqual(row.raw, old.raw),
    (row: Row, old: KnownRow) => isDeepStrictEqual(without(row.raw, row.ordering), without(old.raw, row.ordering)),
  ]) {
    for (const candidates of [present, missing]) {
      for (const row of news) {
        if (pairs.has(row)) continue;
        const old = candidates.find((candidate) => left.has(candidate) && isSame(row, candidate));
        if (!old) continue;
        pairs.set(row, old);
        left.delete(old);
      }
    }
  }
  const unpaired = news.filter((row) => !pairs.has(row));
  const lost = present.filter((old) => left.has(old));
  const hasLostHere = () => [...left].some(isAlive);
  // 兩邊剛好各剩一列，也沒有別的不見：同一列改過。
  if (unpaired.length === 1 && lost.length === 1 && ![...left].some((old) => old !== lost[0] && isAlive(old))) {
    pairs.set(unpaired[0]!, lost[0]!);
    left.delete(lost[0]!);
  }
  const isAmbiguous = hasLostHere();
  let next = olds.length;
  return news.map((row) => {
    const known = pairs.get(row);
    return { row, known, key: known?.source_key ?? `${row.key}#${++next}`, isAmbiguous };
  });
}
