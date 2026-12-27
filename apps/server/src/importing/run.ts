// 轉一輪：一包一包存、標出來源不見的、核對（docs/tasks/import-rows.md）。
import { type Actor, ChangedError, type Database, type DatabaseTransaction, saveAs, savePart } from '@clinova/database';
import {
  changedHere, changeLink, checkCounts, endRun, goneLinks, lastCounts, linkById, linkStates, markMissing, markRead, presentCounts, reasonCounts, rowKey, type SourceCount, startRun, targetTables, unreadCounts,
  waitingLinks, withImportLock,
} from '@clinova/imports/server';
import { type MergeReport, mergeSamePerson, PATIENT } from '@clinova/patients/server';
import { lastVisitDates } from '@clinova/registration/server';
import { OtherVisitsError, VisitProblemsError } from '../visit-flow.ts';
import { Message, type Pack, skippedOf, TARGETS } from './format.ts';
import { type Context, decide, FormatProblem, Importer, type Kept, type Known, loadKnown, loadRefs, ReadBackProblem, type Refs, UnsureProblem } from './pack.ts';

const PACKS_AT_ONCE = 50;
const TRIES = 3;
const LISTED = 50;

export interface RunOptions {
  /** 來源真的少了很多列。 */
  allowMissing?: boolean | undefined;
  /** 這邊不見的，確認過真的是人刪的。 */
  acceptDeleted?: boolean | undefined;
  /** 不合併證號相同的病歷。 */
  noMerge?: boolean | undefined;
}

/** 只有筆數、表名、規則的名稱與對照的編號，沒有任何一列的內容。 */
export interface RunReport {
  /** 空的才算做完。 */
  problems: string[];
  counts: Record<string, SourceCount>;
  reasons: Awaited<ReturnType<typeof reasonCounts>>;
  /** 對照的狀態各幾條。 */
  links: Record<string, number>;
  /** 每張表有幾筆是這邊改過的，和上一輪比多幾筆。 */
  changed: Record<string, { count: number; more: number }>;
  /** 等人決定的對照，最多列 50 條。 */
  waiting: Awaited<ReturnType<typeof waitingLinks>>['list'];
  /** 轉好的列，來源變了卻整列沒有更新到，最多列 50 列；keptCount 是一共幾列。 */
  kept: Kept[];
  keptCount: number;
  /** 等人決定的一共幾件。 */
  waitingCount: number;
  merge: MergeReport | undefined;
}

/** 整輪停下來。存過的留著，修好了重跑就會接下去。 */
export class ImportStopped extends Error {
  override name = 'ImportStopped';
}

export async function importRows(db: Database, actor: Actor, lines: AsyncIterable<string>, options: RunOptions = {}): Promise<RunReport> {
  return locked(db, async () => {
    const messages = parse(lines);
    const first = await messages.next();
    if (first.done || first.value.type !== 'start') throw new ImportStopped('第一行不是開始的那一則');
    const { source, tables } = first.value;
    const before = await presentCounts(db, source);
    const short = [...before].filter(([table, count]) => isShort(count, count - (tables[table] ?? 0))).map(([table, count]) => `${table} 從 ${count} 列變成 ${tables[table] ?? 0} 列`);
    if (short.length && !options.allowMissing) throw new ImportStopped(`來源可能不完整，什麼都沒有存：${short.join('、')}`);

    const context: Context = { source, run: await saveAs(db, actor, (trx) => startRun(trx, source)), read: new Set(), held: new Set() };
    /** 已經有列連過去、卻還沒送的病人。 */
    const early = new Set<string>();
    const received: Record<string, number> = Object.fromEntries(Object.keys(tables).map((table) => [table, 0]));
    const problems: string[] = [];
    let isWhole = false;
    let packs: Pack[] = [];
    let done = 0;
    let behind = 0;
    const kept: Kept[] = [];
    let keptCount = 0;
    const flush = async () => {
      const saved = await savePacks(db, actor, context, packs, done);
      behind += saved.behind;
      keptCount += saved.kept.length;
      kept.push(...saved.kept.slice(0, LISTED - kept.length));
      done += packs.length;
      packs = [];
    };
    for await (const message of messages) {
      if (isWhole) throw new ImportStopped('結束之後又送了東西');
      if (message.type === 'start') throw new ImportStopped('開始的那一則送了兩次');
      if (message.type === 'end') {
        isWhole = true;
        continue;
      }
      for (const { table, key, state, pieces } of message.rows) {
        received[table] = (received[table] ?? 0) + 1;
        if (message.visit) continue;
        // 還沒送的病人，連到他的都沒有存，所以停在這裡不會有人掛錯。
        if (early.has(rowKey(table, key)) && pieces.some((piece) => piece.table === PATIENT)) throw new ImportStopped(`${table}：病人要排在連到他的資料前面送`);
        // 現在不能轉的（例如同一個編號有兩位）不算讀到：不知道新的資料該連到哪一位。
        (state === 'linked' ? context.read : context.held).add(rowKey(table, key));
      }
      for (const row of message.rows) for (const piece of row.pieces) for (const { target, table, key } of Object.values(piece.refs)) {
        if (target === PATIENT && table && key && !context.read.has(rowKey(table, key))) early.add(rowKey(table, key));
      }
      packs.push(message);
      if (packs.length === PACKS_AT_ONCE) await flush();
    }
    await flush();

    if (!isWhole) problems.push('來源沒有讀完：沒有收到結束的那一則');
    for (const [table, count] of Object.entries(received)) if (isWhole && count !== (tables[table] ?? 0)) problems.push(`${table}：來源說有 ${tables[table] ?? 0} 列，收到 ${count} 列`);
    let merge: MergeReport | undefined;
    if (isWhole && !problems.length) {
      const unread = await unreadCounts(db, source, context.run);
      const lost = [...unread].filter(([table, count]) => isShort(before.get(table) ?? 0, count)).map(([table, count]) => `${table} ${count} 列`);
      if (lost.length && !options.allowMissing) problems.push(`一次不見太多列，沒有標成來源已經刪除：${lost.join('、')}`);
      else await saveAs(db, actor, (trx) => markMissing(trx, source, context.run));
      if (!options.noMerge) merge = await saveAs(db, actor, (trx) => mergeSamePerson(trx, (ids) => lastVisitDates(trx, ids)));
    }

    // 有幾包更新不了，不擋上面的標不見與合併：不然一直修不好的一包會讓整個來源停在那裡。
    if (behind) problems.push(`${behind} 包有轉好的資料這次沒有更新到：原因記在那幾列的 unresolved，修好再跑一次`);

    const changed: Record<string, number> = {};
    for (const table of await targetTables(db, source)) {
      if (!Object.hasOwn(TARGETS, table)) continue;
      const gone = await goneLinks(db, source, table);
      if (gone.length && options.acceptDeleted) {
        await saveAs(db, actor, async (trx) => {
          for (const link of gone) await changeLink(trx, link, { state: link.base['#changed'] ? 'deleted_here_changed' : 'deleted_here' });
        });
      } else if (gone.length) problems.push(`${table}：${gone.length} 筆轉好的在這邊不見了。確定是人刪的，加 --accept-deleted 再跑一次`);
      changed[table] = await changedHere(db, source, table, skippedOf(table));
    }
    const { counts, problems: miscounted } = await checkCounts(db, source, tables);
    if (isWhole) problems.push(...miscounted);
    const last = ((await lastCounts(db, source))?.changed ?? {}) as Record<string, number>;
    const links = await linkStates(db, source);
    const waiting = await waitingLinks(db, source, LISTED);
    await saveAs(db, actor, (trx) => endRun(trx, context.run, { tables: counts, changed, links }, problems.length === 0));
    return {
      problems, counts, links, merge, reasons: await reasonCounts(db, source), waiting: waiting.list, waitingCount: waiting.count, kept, keptCount,
      changed: Object.fromEntries(Object.entries(changed).map(([table, count]) => [table, { count, more: count - (last[table] ?? 0) }])),
    };
  });
}

/** 使用者決定一條對照，或一整組（「對照:組」），以哪一邊為準；以來源為準的，下一輪轉的時候才改。 */
export async function decideLink(db: Database, actor: Actor, id: string, choice: 'ours' | 'theirs'): Promise<void> {
  await locked(db, () => saveAs(db, actor, async (trx) => {
    const [link, ...set] = id.split(':') as [string, ...string[]];
    const found = await linkById(trx, link);
    const problem = found ? await decide(trx, found, set.length ? set.join(':') : undefined, choice) : '沒有這一條對照';
    if (problem) throw new ImportStopped(problem);
  }));
}

async function locked<Result>(db: Database, work: () => Promise<Result>): Promise<Result> {
  let result: { value: Result } | undefined;
  await withImportLock(db, async () => { result = { value: await work() }; });
  if (!result) throw new ImportStopped('另一個轉入正在跑');
  return result.value;
}

/** 整張變空，或少超過 1% 而且超過 20 列。 */
const isShort = (before: number, less: number) => before > 0 && (less >= before || (less > 20 && less > before / 100));

/** 訊息只說第幾行、哪一欄不對，不帶內容。 */
async function* parse(lines: AsyncIterable<string>): AsyncGenerator<Message, void> {
  let at = 0;
  for await (const line of lines) {
    at += 1;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      throw new ImportStopped(`第 ${at} 行不是完整的 JSON`);
    }
    const message = Message.safeParse(json);
    if (!message.success) throw new ImportStopped(`第 ${at} 行不合格式：${message.error.issues.slice(0, 5).map(({ path, code }) => `${path.filter((step) => typeof step === 'number' || /^[a-z_]+$/.test(String(step))).join('.')}（${code}）`).join('、')}`);
    yield message.data;
  }
}

/** 存好幾包，一次交易；回傳有幾包存不進去、哪幾列轉好的沒更新到。 */
async function savePacks(db: Database, actor: Actor, context: Context, packs: Pack[], before: number): Promise<{ behind: number; kept: Kept[] }> {
  if (!packs.length) return { behind: 0, kept: [] };
  let at = 0;
  const save = () => saveAs(db, actor, async (trx) => {
    const known = await loadKnown(trx, context, packs);
    const refs = await loadRefs(trx, context, packs, known);
    const unchanged: string[] = [];
    const kept: Kept[] = [];
    let behind = 0;
    for (const [index, pack] of packs.entries()) {
      at = index;
      const saved = await savePack(trx, context, pack, known, refs);
      unchanged.push(...saved.unchanged);
      kept.push(...saved.kept);
      if (saved.isBehind) behind += 1;
    }
    await markRead(trx, context.run, unchanged);
    return { behind, kept };
  });
  for (let tries = 1; ; tries += 1) {
    try {
      return await save();
    } catch (error) {
      // 和別人互相等對方時，資料庫會取消整個交易：整批再來一次。
      if (error instanceof ChangedError && tries < TRIES) continue;
      throw new ImportStopped(`停在第 ${before + at + 1} 包（${packs[at]!.rows[0]!.table}）：${reasonOf(error)}`, { cause: error });
    }
  }
}

/** 存一包；存不進去就只留原始內容。 */
async function savePack(trx: DatabaseTransaction, context: Context, pack: Pack, first: Known, refs: Refs): Promise<{ unchanged: string[]; isBehind: boolean; kept: Kept[] }> {
  let known = first;
  for (let tries = 1; ; tries += 1) {
    try {
      const importer = new Importer(trx, context, pack, refs);
      const unchanged = await importer.compare(known);
      if (!unchanged) await savePart(trx, () => importer.save());
      return { unchanged: unchanged ?? [], isBehind: false, kept: importer.kept };
    } catch (error) {
      if (!isRefused(error)) throw error;
      // 退回之後，手上的編號與版本都不能用了。
      refs.clear();
      known = await loadKnown(trx, context, [pack]);
      if (error instanceof ChangedError && tries < TRIES) continue;
      const importer = new Importer(trx, context, pack, refs);
      const { isBehind } = await importer.recordOnly(known, `存不進去：${reasonOf(error)}`);
      return { unchanged: [], isBehind, kept: importer.kept };
    }
  }
}

/** 資料庫不收這個值（22、23 開頭），或存檔時的檢查不過；其他的是程式或資料庫本身的問題，整輪停。 */
const isRefused = (error: unknown) => error instanceof ChangedError || error instanceof VisitProblemsError || error instanceof OtherVisitsError || error instanceof ReadBackProblem || error instanceof UnsureProblem
  || /^2[23]/.test((error as { code?: string } | null)?.code ?? '');

/** 只說是哪一條規則，不帶資料庫的訊息：裡面可能有那一列的內容。 */
function reasonOf(error: unknown): string {
  const { code, constraint, column } = (error ?? {}) as { code?: string; constraint?: string; column?: string };
  if (error instanceof VisitProblemsError) return '就診底下的內容彼此對不起來';
  if (error instanceof OtherVisitsError) return '連到別次就診';
  if (error instanceof ChangedError || error instanceof ReadBackProblem || error instanceof UnsureProblem || error instanceof FormatProblem) return error.message;
  return [constraint ?? column, code].filter(Boolean).join(' ') || (error as Error | null)?.name || '不明';
}
