// 存一包：和上次換好的內容比，決定新增、更新、不動或列出來（docs/tasks/import-rows.md〈重跑〉）。
// 一包全部成功或全部退回；退回時另外只留原始內容（recordOnly）。
import { isDeepStrictEqual } from 'node:util';
import { ChangedError, type DatabaseTransaction, type Day, type Review, savePart } from '@clinova/database';
import {
  addLinks, addRows, aliveIds, changeLink, changeRow, compareRows, deleteTarget, dropLink, FILLED_HERE, hasChildren, insertTargets, type KnownLink, type KnownRow, linkedTargets, linksWith, loadRows, markRead,
  mergeReview, nextSeq, rowKey, rowsOfVisit, type RowState, type RowValues, unresolvedReview, updateTarget,
} from '@clinova/imports/server';
import { chartHolders, isClear, PATIENT, PATIENT_NUMBER, PERSONAL_NUMBERS, samePersonIds } from '@clinova/patients/server';
import { ITEM_SET_LINE } from '@clinova/orders/server';
import { DONE, importRegistration, lockRegistration, type NewRegistration, REGISTRATION, registrationsOn } from '@clinova/registration/server';
import { INSURED_COLUMNS, lockVisit, setCompleted, VISIT, visitIdOf } from '@clinova/visits/server';
import { correctRegistration, openVisit, register } from '../visit-flow.ts';
import { type Pack, type Piece, type Ref, skippedOf, type SourceRow, TARGETS } from './format.ts';
import { type Matched, matchGroup } from './match.ts';

type Json = Record<string, unknown>;
export type Known = Map<string, KnownRow>;
/** 連到別包的：記在同一個交易裡的每一包共用，沒找到的不記。 */
export type Refs = Map<string, { id: string; isOtherPerson: boolean; isUnsure: boolean }>;

export interface Context {
  source: string;
  run: string;
  /** 這一輪已經收到的列（就診以外的）。病人要先讀過，才知道這個編號有沒有換人。 */
  read: Set<string>;
  /** 這一輪送來、但現在不能轉的列（就診以外的）：之前轉好的留著，新的不連過去。 */
  held: Set<string>;
}

/** 一筆換好的內容，存進 base 比對用。連到別筆的記來源的編號；對不到的是 null，之後對得到了才看得出變了。 */
interface Base extends Json {
  review: Review;
  '#refs': Record<string, string | null>;
}
interface SetState {
  now: Json[];
  /** 整組不動、等人決定的時候，來源那邊的內容。 */
  theirs?: Json[];
  /** 使用者決定以來源為準；記的是決定那時候這邊有哪幾筆、第幾版，之後又有人改過就不算數。 */
  take?: string[];
}
type Item = Matched<SourceRow>;
interface Built {
  piece: Piece;
  base: Base;
  /** 要存進去的值：連到別筆的已經換成這邊的編號。 */
  values: Json;
  /** 對不到、又不能空著的。 */
  blocked: string | undefined;
  notes: Record<string, string>;
  /** 連到的那一筆轉過、但這邊刪掉了的欄位。 */
  deleted: { column: string; symbol: string }[];
}

/** 記帳用的，不是換好的內容。
 *  #sets 整組的（記在掛號）、#sent 上次送來的 unresolved、#theirs 等人決定時來源的內容、#take 決定以來源為準時這邊是第幾版、
 *  #fixed 這邊更正過掛號的病人或健保、純自費、#self 這邊是純自費所以放不進來、#with 跟著哪一組一起決定、#gone 來源沒有這一筆了、#identity 換了人、#manual 要在這邊更正、#changed 這邊刪掉之後來源又改過、
 *  #unsure 來源的這個編號送來過不能轉的（例如有好幾列），之後留下來的不一定是原本那一列。 */
const MARKS = ['#sets', '#sent', '#theirs', '#take', '#with', '#gone', '#identity', '#manual', '#fixed', '#self', '#changed', '#unsure'];
/** 內容換新時照樣留著的。 */
const KEPT = ['#sets', '#sent'];
/** 只留換好的內容，去掉記帳用的。 */
const core = (base: Json) => Object.fromEntries(Object.entries(base).filter(([key]) => !MARKS.includes(key)));
const columnsOf = (base: Json) => Object.keys(base).filter((key) => !key.startsWith('#') && key !== 'review');
const pieceKey = (table: string, part: string) => JSON.stringify([table, part]);
const labelOf = ({ table, part }: { table: string; part: string }) => part || table.slice(table.indexOf('.') + 1);
const isBlank = (value: unknown) => value === null || value === undefined;
const asText = (value: unknown) => (value === null || value === undefined ? null : String(value));
/** 資料庫說的「這個位置已經有了」。 */
const TAKEN = new Set(['23505', '23P01']);
const ONLY_SELF = '這邊把這次就診更正成純自費了，來源的健保內容放不進來，只能以這邊為準';
/** 只有健保的就診能放的。 */
const isInsured = ({ values }: Piece) => values.funding === 'nhi' || ['nhi_points', 'copay', 'copay_government'].includes(String(values.kind));
/** 去掉就診上只有健保能填的那幾欄；沒有送的照原樣。 */
function withoutInsured(piece: Piece): Piece {
  const omit = <Value>(from: Record<string, Value>) => Object.fromEntries(Object.entries(from).filter(([name]) => !INSURED_COLUMNS.includes(name)));
  const [values, review] = [omit(piece.values), omit(piece.review)];
  return Object.values(piece.values).filter((value) => !isBlank(value)).length === Object.values(values).filter((value) => !isBlank(value)).length ? piece : { ...piece, values, review };
}
/** 編號可能換了人：姓名和生日至少要有一樣沒變，才看得出是同一位；有空白、比不出來的，再看證號。
 *  isUnsure：這個編號有過好幾列，姓名和生日只有一樣沒變還不夠，也要看證號。 */
function isMaybeOther(item: Item, identity: string[], old: Json, now: Json, isUnsure: boolean): boolean {
  const both = identity.map((name) => [old[name] ?? null, now[name] ?? null]);
  if (!isUnsure && both.some(([before, after]) => isClear(before) && before === after)) return false;
  // 都沒變：解不開的字看起來一樣，所以連原始內容一起比。
  const given = (base: Json) => identity.map((name) => [base[name] ?? null, (base.review as Review | undefined)?.[name]?.raw ?? null]);
  if (isDeepStrictEqual(given(old), given(now))) return false;
  if (both.every(([before, after]) => isClear(before) && isClear(after) && before !== after)) return true;
  const numbers = item.row.pieces.filter(({ table, values }) => table === PATIENT_NUMBER && PERSONAL_NUMBERS.includes(String(values.kind)));
  return !numbers.some(({ values }) => item.known!.links.some(({ target_table, base }) => target_table === PATIENT_NUMBER && base.kind === values.kind && base.value === values.value));
}
/** 別的還連著，刪不掉。 */
const STILL_LINKED = '23503';

/** 一次讀出好幾包記下的列。編號重複的一直問到沒有為止：#第幾個不跳號，列也不會刪掉。 */
export async function loadKnown(trx: DatabaseTransaction, { source }: Context, packs: Pack[]): Promise<Known> {
  const rows = packs.flatMap((pack) => pack.rows);
  const known = await loadRows(trx, source, rows.filter((row) => !row.group));
  const groups = new Map(rows.filter((row) => row.group).map((row) => [rowKey(row.table, row.key), row]));
  for (let from = 1, size = 4; groups.size; from += size, size *= 2) {
    const found = await loadRows(trx, source, [...groups.values()].flatMap(({ table, key }) => Array.from({ length: size }, (_, at) => ({ table, key: `${key}#${from + at}` }))));
    for (const [key, row] of found) known.set(key, row);
    for (const [group, { table, key }] of groups) if (!known.has(rowKey(table, `${key}#${from + size - 1}`))) groups.delete(group);
  }
  return known;
}

const foundBy = (link: KnownLink) => ({ id: link.target_id, isOtherPerson: link.base['#identity'] === true, isUnsure: link.base['#unsure'] === true });
const symbolOf = (table: string, key: string, target: string, part: string) => JSON.stringify([table, key, target, part]);
function refOf(symbol: string): Ref {
  const [table, key, target, part] = JSON.parse(symbol) as [string, string, string, string];
  return { table, key, target, part, missing: 'blank' };
}

/** 一次找好幾包已經有的、和要連到別包的每一筆；對照還在、那一筆也還在的才算。 */
export async function loadRefs(trx: DatabaseTransaction, { source }: Context, packs: Pack[], known: Known): Promise<Refs> {
  const wanted = new Map<string, { table: string; key: string }>();
  for (const pack of packs) for (const row of pack.rows) for (const piece of row.pieces) for (const { table, key } of Object.values(piece.refs)) if (table && key) wanted.set(rowKey(table, key), { table, key });
  const rows = [...known.values(), ...(await loadRows(trx, source, [...wanted.values()])).values()];
  const alive = await aliveTargets(trx, rows.flatMap((row) => row.links));
  return new Map(rows.flatMap((row) => row.links.filter((link) => alive.has(pieceKey(link.target_table, link.target_id)))
    .map((link) => [symbolOf(row.source_table, row.source_key, link.target_table, link.part), foundBy(link)])));
}

/** 做做看：碰到預料中的那幾種錯，退回這一段、回 undefined。 */
async function attempt<Result>(trx: DatabaseTransaction, work: () => Promise<Result>, isExpected: (code: string) => boolean): Promise<Result | undefined> {
  try {
    return await savePart(trx, work);
  } catch (error) {
    if (isExpected((error as { code?: string } | null)?.code ?? '')) return undefined;
    throw error;
  }
}

/** 對照指到的那幾筆，哪些還在。 */
async function aliveTargets(trx: DatabaseTransaction, links: KnownLink[]): Promise<Set<string>> {
  const alive = new Set<string>();
  for (const [table, group] of Map.groupBy(links, (link) => link.target_table)) {
    for (const id of await aliveIds(trx, table, group.map(({ target_id }) => target_id))) alive.add(pieceKey(table, id));
  }
  return alive;
}

/** 整次就診先不動。isGone：這邊已經把掛號刪掉了。 */
interface Hold {
  reason: string;
  isGone?: boolean;
}

/** 轉好的一列，來源變了卻沒有更新到；編號是它的第一條對照。 */
export interface Kept {
  id: string;
  source_table: string;
  reason: string;
}

export class Importer {
  readonly #trx: DatabaseTransaction;
  readonly #context: Context;
  readonly #pack: Pack;
  #items: Item[] = [];
  readonly kept: Kept[] = [];
  /** 每一列這次要加的說明，存進 unresolved。 */
  readonly #notes = new Map<Item, Record<string, string>>();
  /** 還沒存的對照。 */
  readonly #newLinks: KnownLink[] = [];
  readonly #written: { table: string; id: string; given: Json }[] = [];
  readonly #refs: Refs;
  /** 整組不動時，它們連著的那幾筆也不能動；記的是跟著哪一組。 */
  readonly #frozen = new Map<string, string>();
  /** 其中因為人改過而不能換的：來源那一項沒變，也要跟著一起決定。 */
  readonly #stuck = new Set<string>();
  /** 人把這次就診更正成純自費，來源還是健保：健保的內容放不進來。 */
  #isOursSelf = false;
  #visitId = '';
  #isNewVisit = false;
  /** 鎖住就診時的版本：之後這一包自己改的不算別人改過。 */
  #visitVersion = 0;
  /** 來源從完診改回還沒完診。 */
  #isReopened = false;
  /** 還沒存的新的幾筆：同一張表的一次存。 */
  #adding: { item: Item; built: Built; values: Json }[] = [];
  /** 每張表排到第幾個。 */
  readonly #seqs = new Map<string, number>();
  #hold: Hold | undefined;
  #states = new Map<Item, { state: RowState; reason: string | null }>();
  #visit: Awaited<ReturnType<typeof openVisit>> | undefined;

  constructor(trx: DatabaseTransaction, context: Context, pack: Pack, refs: Refs) {
    this.#refs = refs;
    this.#trx = trx;
    this.#context = context;
    this.#pack = pack;
  }

  async #match(known: Known): Promise<void> {
    const groups = Map.groupBy(this.#pack.rows, (row) => rowKey(row.table, row.key));
    const matched = new Map<SourceRow, Item>();
    for (const rows of groups.values()) {
      const [first] = rows as [SourceRow, ...SourceRow[]];
      if (!first.group) {
        if (rows.length > 1) throw new FormatProblem(`${first.table}：同一個編號送了兩次，又沒有說可能重複`);
        matched.set(first, { row: first, key: first.key, known: known.get(rowKey(first.table, first.key)), isAmbiguous: false });
        continue;
      }
      const olds: KnownRow[] = [];
      for (let nth = 1, old; (old = known.get(rowKey(first.table, `${first.key}#${nth}`))); nth += 1) olds.push(old);
      const isPlain = olds.length === rows.length && olds.every((old, at) => old.missing_since === null && isDeepStrictEqual(old.raw, rows[at]!.raw));
      const alive = isPlain ? new Set<string>() : await aliveTargets(this.#trx, olds.flatMap((old) => old.links));
      for (const item of matchGroup(rows, olds, (old) => old.links.some((link) => alive.has(pieceKey(link.target_table, link.target_id))))) matched.set(item.row, item);
    }
    this.#items = this.#pack.rows.map((row) => matched.get(row)!);
    for (const item of this.#items) {
      if (item.known?.last_run_id === this.#context.run) throw new FormatProblem(`${item.row.table}：同一個編號在這一輪送了兩次`);
    }
  }

  /** 和上次比，只讀。整包都一樣就回傳那幾列的編號，只要記輪次；不一樣再叫 save。 */
  async compare(known: Known): Promise<string[] | undefined> {
    await this.#match(known);
    this.#hold = await this.#holdVisit();
    this.#states = new Map(this.#items.map((item) => [item, this.#stateOf(item, this.#hold?.reason)]));
    if (!await this.#isUnchanged(this.#states)) return undefined;
    // 還沒寫進資料庫；先記在手上，同一批又送來一次才認得出來。
    for (const item of this.#items) item.known!.last_run_id = this.#context.run;
    return this.#items.map((item) => item.known!.id);
  }

  /** 存一包；先叫 compare。 */
  async save(): Promise<void> {
    const [states, hold] = [this.#states, this.#hold];
    // 對照要連到來源的列，所以新的列先存。
    const news = this.#items.filter((item) => !item.known);
    for (const item of this.#items) {
      if (!item.known?.links.length || item.row.state === 'linked') continue;
      this.#note(item, '整列', `來源現在不能轉：${item.row.reason}`);
      // 就診看掛號；病人只記在病人那一筆，回來時看有沒有換人。
      const patient = item.known.links.find(({ target_table }) => target_table === PATIENT);
      for (const link of this.#pack.visit ? [] : patient ? [patient] : item.known.links) if (!link.base['#unsure']) await this.#setLink(link, { base: { ...link.base, '#unsure': true } });
    }
    const added = await addRows(this.#trx, this.#context.run, this.#context.source, news.map((item) => ({ table: item.row.table, key: item.key, values: this.#rowValues(item, states.get(item)!) })));
    for (const [at, item] of news.entries()) item.known = added[at];
    const active = this.#items.filter((item) => states.get(item)!.state === 'linked' && item.row.state === 'linked');
    if (hold) {
      for (const item of active) {
        if (!hold.isGone && item.known!.links.length && !await this.#isSourceSame(item)) this.#keep(item, '這一包', hold.reason);
        if (hold.isGone) for (const piece of item.row.pieces) await this.#noteGone(item, await this.#build(piece, item));
      }
    } else if (this.#pack.visit) await this.#saveVisitPack(active);
    else await this.#savePieces(active);
    await this.#flush();
    await this.#verify();
    await this.#finishRows(states);
    // 別包可能連到這一包的，記下的可能已經不對。
    if (!this.#pack.visit) this.#refs.clear();
  }

  /** 一包存不進去：只留原始內容與輪次。回傳有沒有已經轉好、卻沒更新到的列。 */
  async recordOnly(known: Known, reason: string): Promise<{ isBehind: boolean }> {
    await this.#match(known);
    let isBehind = false;
    for (const item of this.#items) {
      const { row } = item;
      if (item.known?.links.length) {
        isBehind = true;
        this.#keep(item, '這一包', reason);
        await changeRow(this.#trx, this.#context.run, item.known, this.#rowValues(item, { state: 'linked', reason: null }));
        continue;
      }
      const values = this.#rowValues(item, row.state === 'linked' ? { state: 'pending', reason } : { state: row.state, reason: row.reason });
      if (item.known) await changeRow(this.#trx, this.#context.run, item.known, values);
      else await addRows(this.#trx, this.#context.run, this.#context.source, [{ table: row.table, key: item.key, values }]);
    }
    return { isBehind };
  }

  // ---- 來源的列 ----

  /** 已經轉好的一列，來源變了卻整列不動：除了記進 unresolved，也列在這一輪的結果裡。 */
  #keep(item: Item, name: string, reason: string): void {
    this.#note(item, name, reason);
    const [link] = item.known!.links;
    if (link) this.kept.push({ id: link.id, source_table: item.row.table, reason });
  }

  #note(item: Item, name: string, reason: string): void {
    this.#notes.set(item, { ...this.#notes.get(item), [name]: reason });
  }

  #stateOf({ row, known, isAmbiguous }: Item, hold: string | undefined): { state: RowState; reason: string | null } {
    // 轉好的不退回待處理。
    if (known?.links.length) return { state: 'linked', reason: null };
    if (row.state !== 'linked') return { state: row.state, reason: row.reason };
    if (hold) return { state: 'pending', reason: hold };
    if (isAmbiguous) return { state: 'pending', reason: '分不出是哪一項' };
    return { state: 'linked', reason: null };
  }

  #rowValues(item: Item, { state, reason }: { state: RowState; reason: string | null }): RowValues {
    const { row, known } = item;
    const given = Object.entries(row.unresolved);
    // 來源沒變時，人處理完清掉的不會又跑回來；上次沒送過的才加。
    const kept = known?.state === 'linked' && isDeepStrictEqual(known.raw, row.raw) ? given.filter(([name]) => (known.unresolved && name in known.unresolved) || !sentOf(known).includes(name)) : given;
    const unresolved = { ...Object.fromEntries(kept), ...this.#notes.get(item) };
    return { raw: row.raw, state, reason, unresolved: Object.keys(unresolved).length ? unresolved : null };
  }

  async #finishRows(states: Map<Item, { state: RowState; reason: string | null }>): Promise<void> {
    const values = new Map<Item, RowValues>();
    for (const item of this.#items) {
      const known = item.known!;
      let state = states.get(item)!;
      if (state.state === 'linked' && known.links.length === 0) state = { state: 'pending', reason: Object.values(this.#notes.get(item) ?? {})[0] ?? '沒有任何一筆轉得進來' };
      values.set(item, this.#rowValues(item, state));
      const [first] = known.links;
      const sent = Object.keys(item.row.unresolved);
      if (first && !isDeepStrictEqual(sentOf(known), sent)) await this.#setLink(known.links.find((link) => '#sent' in link.base) ?? first, { sent });
    }
    await addLinks(this.#trx, this.#newLinks);
    const unchanged: string[] = [];
    for (const [item, next] of values) {
      const known = item.known!;
      if (known.missing_since === null && (['raw', 'state', 'reason', 'unresolved'] as const).every((name) => isDeepStrictEqual(known[name], next[name]))) {
        if (known.last_run_id !== this.#context.run) unchanged.push(known.id);
      } else await changeRow(this.#trx, this.#context.run, known, next);
    }
    await markRead(this.#trx, this.#context.run, unchanged);
  }

  // ---- 換成要存的內容 ----

  /** 連到的那一筆在這邊的編號；對不到或已經不在是 undefined。 */
  async #resolve(ref: Ref): Promise<{ symbol: string; id: string | undefined; isOtherPerson: boolean; isUnsure?: boolean; isDeleted?: boolean }> {
    const local = ref.row === undefined ? undefined : this.#items[ref.row];
    if (ref.row !== undefined && !local) throw new FormatProblem('連到的那一列不在這一包裡');
    const [table, key] = local ? [local.row.table, local.key] : [ref.table!, ref.key!];
    const symbol = symbolOf(table, key, ref.target, ref.part);
    const find = (row: KnownRow | undefined) => row?.links.find((link) => link.target_table === ref.target && link.part === ref.part);
    if (local && this.#adding.length) await this.#flush();
    const cached = this.#refs.get(symbol);
    if (cached) return { symbol, ...cached };
    const link = find(local ? local.known : (await loadRows(this.#trx, this.#context.source, [{ table, key }])).get(rowKey(table, key)));
    // 這一包剛建立的一定在；記下的要確認這邊沒有刪掉。
    const isThere = link && (this.#newLinks.includes(link) || (await aliveTargets(this.#trx, [link])).size > 0);
    if (!isThere) return { symbol, id: undefined, isOtherPerson: false, isDeleted: link !== undefined };
    const found = foundBy(link);
    this.#refs.set(symbol, found);
    return { symbol, ...found };
  }

  async #build(given: Piece, item: Item): Promise<Built> {
    const piece = this.#isOursSelf && given.table === VISIT ? withoutInsured(given) : given;
    if (piece !== given) this.#note(item, labelOf(piece), ONLY_SELF);
    const refs: Record<string, string | null> = {};
    const values: Json = { ...piece.values };
    const review: Review = { ...piece.review };
    const notes: Record<string, string> = {};
    const deleted: Built['deleted'] = [];
    let blocked: string | undefined;
    for (const [column, ref] of Object.entries(piece.refs)) {
      const { symbol, id: found, isOtherPerson, isUnsure: isWaiting, isDeleted } = await this.#resolve(ref);
      // 連到的那個編號現在有好幾列，或留下來的還在等人決定：原本就連著的照舊，新的不連。
      const isUnsure = ref.target !== PATIENT && ref.row === undefined && (isWaiting || this.#context.held.has(rowKey(ref.table!, ref.key!)))
        && !item.known?.links.some(({ target_table, part, base }) => target_table === piece.table && part === piece.part && ((base['#refs'] ?? {}) as Json)[column] === symbol);
      const id = isUnsure ? undefined : found;
      refs[column] = id === undefined ? null : symbol;
      values[column] = id ?? null;
      if (id !== undefined) {
        blocked ??= this.#whyNotPatient(ref, isOtherPerson);
        continue;
      }
      if (isDeleted) deleted.push({ column, symbol });
      // 處方在這邊刪掉了，它的費用不建回來。
      if (isDeleted && piece.set && ref.row !== undefined) {
        blocked = notes[labelOf(piece)] = '連到的那一筆這邊已經刪掉';
        continue;
      }
      if (ref.missing === 'review') review[column] = { raw: ref.key ?? null, reason: '要確認：對不到來源的那一筆' };
      else if (ref.missing === 'blank') notes[`${labelOf(piece)}：${column}`] = '連到的那一筆還沒轉好，或這邊已經刪掉';
      else blocked = `對不到${ref.table ?? item.row.table}的那一筆`;
    }
    return { piece, base: { ...piece.values, review, '#refs': refs, ...(piece.set && { '#set': piece.set }) }, values: { ...values, review }, blocked, notes, deleted };
  }

  /** 連到別包的病人：編號換了人、或這一輪還沒讀到，都不能掛上去。 */
  #whyNotPatient(ref: Ref, isOtherPerson: boolean): string | undefined {
    if (ref.target !== PATIENT || ref.row !== undefined) return undefined;
    if (isOtherPerson) return '來源的這個編號可能換了人';
    const [table, key] = [ref.table!, ref.key!];
    return this.#context.read.has(rowKey(table, key)) || this.#context.read.has(rowKey(table, key.replace(/#\d+$/, ''))) ? undefined : '來源這一輪沒有送這位病人，或現在不能轉';
  }

  /** 這一列現在連到的病人不能確定，或上次連到的那位換了人：整列都不能動，刪也不行。上次那位只是來源不再有的，例如來源自己合併了，照平常的規則改掛。 */
  async #patientProblem(item: Item): Promise<string | undefined> {
    const now = item.row.pieces.flatMap((piece) => Object.values(piece.refs));
    const before = item.known!.links.flatMap((link) => Object.values((link.base['#refs'] ?? {}) as Record<string, string | null>)).filter((symbol) => symbol !== null).map(refOf);
    for (const [at, ref] of [...now, ...before].entries()) {
      if (ref.target !== PATIENT || ref.row !== undefined || (ref.table === item.row.table && ref.key === item.key)) continue;
      const { id, isOtherPerson } = await this.#resolve(ref);
      const reason = id === undefined || (at >= now.length && !isOtherPerson) ? undefined : this.#whyNotPatient(ref, isOtherPerson);
      if (reason) return reason;
    }
    return undefined;
  }

  /** 上次換好的那一筆連得到、現在只是這邊刪掉了：來源沒有變，照上次的寫。 */
  #sameAsBefore(built: Built, old: Json): Built {
    const same = built.deleted.filter(({ column, symbol }) => ((old['#refs'] ?? {}) as Json)[column] === symbol);
    if (!same.length) return built;
    const names = same.map(({ column }) => column);
    const review = Object.fromEntries(Object.entries(built.base.review).filter(([column]) => !names.includes(column) || column in built.piece.review));
    return { ...built, base: { ...built.base, review, '#refs': { ...built.base['#refs'], ...Object.fromEntries(same.map(({ column, symbol }) => [column, symbol])) } }, values: { ...built.values, review } };
  }

  /** 整組和上次記下的比。 */
  #setAsBefore(builts: Built[], old: Json[]): Built[] {
    return builts.map((built) => {
      const before = old.find(({ table, part }) => table === built.piece.table && part === built.piece.part);
      return before ? this.#sameAsBefore(built, before.base as Json) : built;
    });
  }

  /** 來源這一列換好的內容，每一筆、每一組都和上次一樣。 */
  async #isSourceSame(item: Item): Promise<boolean> {
    const { known, row } = item;
    const plain = row.pieces.filter((piece) => !piece.set);
    const links = new Map(known!.links.filter((link) => !link.base['#set']).map((link) => [pieceKey(link.target_table, link.part), link]));
    if (plain.length !== links.size) return false;
    for (const piece of plain) {
      const link = links.get(pieceKey(piece.table, piece.part));
      if (!link || !isDeepStrictEqual(core(link.base), this.#sameAsBefore(await this.#build(piece, item), core(link.base)).base)) return false;
    }
    return this.#areSetsSame(known!, await this.#buildSets(item));
  }

  #areSetsSame(known: KnownRow, sets: Map<string, Built[]>): boolean {
    const stored = storedSets(known);
    return [...new Set([...Object.keys(stored), ...sets.keys()])].every((name) => {
      const now = stored[name]?.now ?? [];
      return isDeepStrictEqual(now, symbolsOf(this.#setAsBefore(sets.get(name) ?? [], now)));
    });
  }

  /** 這次就診的整組：每一筆的表、部分與內容。 */
  async #buildSets(item: Item): Promise<Map<string, Built[]>> {
    const sets = new Map<string, Built[]>();
    for (const piece of item.row.pieces) if (piece.set) sets.set(piece.set, [...(sets.get(piece.set) ?? []), await this.#build(piece, item)]);
    return sets;
  }

  /** 整包都和上次一樣：每一列、每一筆、每一組，而且沒有在等人決定的。 */
  async #isUnchanged(states: Map<Item, { state: RowState; reason: string | null }>): Promise<boolean> {
    for (const item of this.#items) {
      const { known, row } = item;
      const { state, reason } = states.get(item)!;
      if (!known || known.missing_since !== null || known.state !== state || known.reason !== reason || !isDeepStrictEqual(known.raw, row.raw)) return false;
      if (row.state !== 'linked' && known.links.length) return false;
      if (state !== 'linked') continue;
      if (known.unresolved && Object.keys(known.unresolved).some((name) => !(name in row.unresolved))) return false;
      if (known.links.some((link) => link.state === 'conflict' || link.state === 'deleted_here_changed' || link.base['#take'] || link.base['#unsure'])) return false;
      if (!isDeepStrictEqual(sentOf(known), Object.keys(row.unresolved)) && known.links.length) return false;
      if (Object.values(storedSets(known)).some((set) => set.theirs || set.take) || !await this.#isSourceSame(item)) return false;
    }
    return true;
  }

  // ---- 一筆一筆存 ----

  #insert(item: Item, built: Built, target_id: string): void {
    const link: KnownLink = { id: '', version: 0, source_row_id: item.known!.id, target_table: built.piece.table, part: built.piece.part, target_id, base: built.base, state: 'ok' };
    item.known!.links.push(link);
    this.#newLinks.push(link);
  }

  /** 改就診底下的任何一筆之前先占住就診；什麼都不用改的，就診的版本不會動。 */
  async #claim() {
    if (!this.#pack.visit) return undefined;
    this.#visit ??= await openVisit(this.#trx, this.#isNewVisit ? { id: this.#visitId, version: 1 } : (await compareRows(this.#trx, VISIT, [{ id: this.#visitId, given: {} }])).get(this.#visitId)!, this.#isNewVisit);
    return this.#visit.claimed;
  }

  /** 改對照；這一包剛建立的還沒存，改手上的就好。 */
  async #setLink(link: KnownLink, { sent, ...changes }: { base?: Json; state?: KnownLink['state']; sent?: string[] }): Promise<void> {
    if (sent) changes.base = { ...link.base, '#sent': sent };
    if (this.#newLinks.includes(link)) Object.assign(link, changes);
    else await changeLink(this.#trx, link, changes);
  }

  /** 從就診抄過來的欄位。 */
  async #inherited(table: string): Promise<Json> {
    const names = TARGETS[table]!;
    if (!names.length) return {};
    const visit = await this.#claim();
    if (!visit) throw new FormatProblem(`${table} 只能放在就診的那一包裡`);
    const from: Json = { visit_id: visit.id, visit_ref: visit.id, patient_id: visit.patient_id, payer: visit.payer, visit_date: visit.visit_date };
    return Object.fromEntries(names.map((name) => [name, from[name]]));
  }

  async #create(item: Item, built: Built): Promise<void> {
    const { piece } = built;
    if (built.blocked) return this.#note(item, labelOf(piece), built.blocked);
    if (this.#isOursSelf && isInsured(piece)) return this.#note(item, labelOf(piece), ONLY_SELF);
    // 位置可能被占住的，先試一次：建立不了就連占住就診也退回，就診的版本不會變。
    if (piece.slot && !this.#isNewVisit) {
      await this.#flush();
      const visit = this.#visit;
      const values = { ...built.values, review: orNull(built.base.review) };
      const isAdded = await attempt(this.#trx, async () => {
        this.#adding.push({ item, built, values: { ...values, ...await this.#inherited(piece.table) } });
        await this.#flush();
        return true;
      }, (code) => TAKEN.has(code));
      if (isAdded) return;
      this.#adding = [];
      this.#visit = visit;
      if (piece.table === PATIENT_NUMBER) await this.#checkChart(built, item);
      return this.#note(item, labelOf(piece), '這個位置已經有別的，沒有建立');
    }
    const inherited = await this.#inherited(piece.table);
    const seq = piece.auto_seq ? { seq: await this.#nextSeq(piece.table, built.values) } : {};
    this.#adding.push({ item, built, values: { ...built.values, ...inherited, ...seq, review: orNull(built.base.review) } });
  }

  /** 接在最後：同一次就診，或同一個組合。 */
  async #nextSeq(table: string, values: Json): Promise<number> {
    const [column, owner] = table === ITEM_SET_LINE ? ['set_id' as const, String(values.set_id)] : ['visit_id' as const, this.#visitId];
    const key = pieceKey(table, owner);
    const seq = this.#seqs.get(key) ?? (column === 'visit_id' && this.#isNewVisit ? 1 : await nextSeq(this.#trx, table, column, owner));
    this.#seqs.set(key, seq + 1);
    return seq;
  }

  /** 病歷號被占住：占住的是另一位轉進來的病人，只有號碼不建立；是人先在這邊建好的，可能就是同一位，整包先待處理；已經轉好的病人不會多一位，一樣只有號碼不建立。 */
  async #checkChart({ values }: Built, item: Item): Promise<void> {
    if (values.kind !== 'chart' || !item.known!.links.some((link) => link.target_table === PATIENT && this.#newLinks.includes(link))) return;
    const holders = await chartHolders(this.#trx, String(values.value));
    const linked = await linkedTargets(this.#trx, PATIENT, holders);
    if (holders.some((id) => !linked.has(id))) throw new UnsureProblem('這邊已經有同一個病歷號、沒有來源的病人，先確認是不是同一位');
  }

  async #flush(): Promise<void> {
    for (const [table, rows] of Map.groupBy(this.#adding, ({ built }) => built.piece.table)) {
      const ids = await insertTargets(this.#trx, table, rows.map(({ values }) => values));
      for (const [at, { item, built }] of rows.entries()) {
        this.#written.push({ table, id: ids[at]!, given: built.values });
        this.#insert(item, built, ids[at]!);
      }
    }
    this.#adding = [];
  }

  /** 刪掉這邊的那一筆和它的對照。 */
  async #drop(item: Item, link: KnownLink, version: number | undefined): Promise<void> {
    if (version !== undefined) await deleteTarget(this.#trx, link.target_table, { id: link.target_id, version });
    await dropLink(this.#trx, link);
    this.#refs.delete(symbolOf(item.row.table, item.key, link.target_table, link.part));
    item.known!.links = item.known!.links.filter((one) => one !== link);
  }

  /** 這邊那一筆和上次換好的一不一樣；連到別筆的，比現在對到的編號。
   *  isWhole：每一欄都比，來源沒送過的欄位有人填了也算改過。sending：這次要存進去的，程式自己填的欄位也要被蓋掉時才比。 */
  async #compare(link: KnownLink, base: Json, refs: Json, { isWhole = true, sending = {} }: { isWhole?: boolean; sending?: Json } = {}): Promise<{ version: number; ours: Json; isSame: boolean } | undefined> {
    const found = (await compareRows(this.#trx, link.target_table, [{ id: link.target_id, given: Object.fromEntries(columnsOf(base).map((name) => [name, base[name]])) }])).get(link.target_id);
    if (!found) return undefined;
    const skipped = skippedOf(link.target_table);
    const isEmpty = (name: string) => !(name in base) && ((FILLED_HERE.includes(name) && !(name in sending)) || isBlank(found.ours[name]));
    const columns = isWhole ? Object.keys(found.ours).filter((name) => !skipped.includes(name) && !(name in refs) && !isEmpty(name)) : columnsOf(base);
    const isSame = columns.every((name) => isDeepStrictEqual(found.ours[name], found.given[name]))
      && Object.entries(refs).every(([name, id]) => asText(found.ours[name]) === asText(id))
      && isDeepStrictEqual(unresolvedReview(found.ours.review as Review | null), base.review ?? {});
    return { version: found.version, ours: found.ours, isSame };
  }

  /** 上次連到的那幾筆，現在在這邊的編號。 */
  async #oldRefs(base: Json): Promise<Json> {
    const ids: Json = {};
    for (const [column, symbol] of Object.entries((base['#refs'] ?? {}) as Record<string, string | null>)) {
      if (symbol === null) ids[column] = null;
      else {
        ids[column] = (await this.#resolve(refOf(symbol))).id ?? null;
      }
    }
    return ids;
  }

  /** 來源現在的內容，和上次、和這邊比。 */
  async #versus(given: Built, link: KnownLink) {
    const old = core(link.base);
    const built = this.#sameAsBefore(given, old);
    const refIds = Object.fromEntries(Object.keys(built.piece.refs).map((column) => [column, built.values[column]]));
    // 上次有、這次沒送的欄位，就是變成空白。
    const blank: Json = Object.fromEntries([...columnsOf(old), ...Object.keys((old['#refs'] ?? {}) as Json)].filter((name) => !(name in built.values)).map((name) => [name, null]));
    return { old, built, blank, refIds, target: await this.#compare(link, { ...blank, ...built.base }, refIds, { isWhole: false }) };
  }

  /** 費用連著的這一項處方（或它的執行、調劑），人改過所以不會照來源改，健保或自費又和來源不同：費用照來源換就對不起來。
   *  回傳要跟著一起決定的：這一項，和它往上連到的處方；沒有卡住是空的。 */
  async #stuckWith(symbol: string): Promise<string[]> {
    const { table, key, target: target_table, part } = refOf(symbol);
    const item = this.#items.find((one) => one.row.table === table && one.key === key);
    const link = item?.known!.links.find((one) => one.target_table === target_table && one.part === part);
    const piece = item?.row.pieces.find((one) => one.table === target_table && one.part === part);
    if (!item || !link || !piece || this.#newLinks.includes(link)) return [];
    for (const ref of Object.values(piece.refs)) {
      const parent = ref.row === undefined ? undefined : this.#items[ref.row];
      const up = parent && symbolOf(parent.row.table, parent.key, ref.target, ref.part);
      const above = up && up !== symbol ? await this.#stuckWith(up) : [];
      if (above.length) return [symbol, ...above];
    }
    const { old, built, target } = await this.#versus(await this.#build(piece, item), link);
    if (!target || (target.ours.funding ?? null) === (built.base.funding ?? null) || link.base['#take'] === target.version) return [];
    return (await this.#compare(link, old, await this.#oldRefs(old), { sending: built.values }))!.isSame ? [] : [symbol];
  }

  /** 已經有對照的一筆。 */
  async #change(item: Item, given: Built, link: KnownLink): Promise<void> {
    const { old, built, blank, refIds, target } = await this.#versus(given, link);
    const { table, part, identity } = built.piece;
    const isSourceSame = isDeepStrictEqual(old, built.base);
    if (!target) return this.#noteGone(item, built);
    const accept = () => this.#setLink(link, { base: { ...built.base, ...keep(link.base, KEPT) }, state: 'ok' });
    if (target.isSame) {
      if (!isSourceSame || link.state !== 'ok' || link.base['#unsure']) await accept();
      return;
    }
    const symbol = symbolOf(item.row.table, item.key, table, part);
    // 來源要改掛的那位，人已經照著更正了，來源卻又改回來。
    const isUndone = table === REGISTRATION && link.base['#manual'] === true && (target.ours.payer !== built.base.payer || asText(target.ours.patient_id) !== asText(refIds.patient_id));
    if (isSourceSame && !isUndone && !this.#stuck.has(symbol) && !(link.base['#with'] && link.base['#take'] === target.version)) {
      // 來源改回上次的樣子：不用再決定了，這邊補正過的照舊。
      if (link.state !== 'ok' || link.base['#take'] || link.base['#unsure']) await accept();
      return;
    }
    const conflict = async (reason: string, marks: Json) => {
      this.#note(item, labelOf(built.piece), reason);
      const base = { ...old, ...keep(link.base, [...KEPT, '#unsure']), ...marks };
      if (link.state !== 'conflict' || !isDeepStrictEqual(link.base, base)) await this.#setLink(link, { base, state: 'conflict' });
    };
    if (identity.length && isMaybeOther(item, identity, old, built.base, link.base['#unsure'] === true)) return conflict('來源的這個編號可能換了人', { '#identity': true });
    const oldRefs = await this.#oldRefs(old);
    let before = old;
    let isOurPatient = true;
    if (table === REGISTRATION) {
      isOurPatient = target.ours.payer === built.base.payer && asText(target.ours.patient_id) === asText(refIds.patient_id);
      const isMoved = built.base.payer !== old.payer || !isDeepStrictEqual(built.base['#refs'].patient_id, ((old['#refs'] ?? {}) as Json).patient_id);
      if ((isMoved || isUndone) && !isOurPatient) return conflict('來源把這次掛號改給別的病人，或健保和純自費互換了，要在這邊更正', { '#manual': true });
      // 人已經照來源更正好了：這兩欄不算人改的，其他欄照平常的規則。
      if (isMoved) {
        before = { ...old, payer: built.base.payer };
        oldRefs.patient_id = refIds.patient_id;
      }
    }
    // 更正成純自費時，健保的那幾欄本來就要清掉，不算人改的。
    if (table === VISIT && this.#isOursSelf) before = Object.fromEntries(Object.entries(old).filter(([name]) => !INSURED_COLUMNS.includes(name)));
    // 之前決定過，而且決定之後這邊沒有再改。
    const isTaken = link.base['#take'] === (table === VISIT ? this.#visitVersion : target.version);
    const theirs = { '#theirs': built.base, ...(isTaken && { '#take': link.base['#take'] }), ...(!isOurPatient && { '#fixed': true }) };
    const group = this.#frozen.get(symbol);
    // 病人已經在上面看過有沒有換人。
    if (!isTaken && !identity.length && link.base['#unsure']) return conflict('這個編號之前有好幾列，看不出留下來的是不是原本那一列', theirs);
    if (group) return conflict('連著的費用或收付款兩邊都改過，先不動', { ...theirs, '#with': group });
    if (built.blocked) return conflict(built.blocked, theirs);
    if (this.#isOursSelf && isInsured(built.piece)) return conflict(ONLY_SELF, { ...theirs, '#self': true });
    if (!isTaken && !(await this.#compare(link, before, oldRefs, { sending: built.values }))!.isSame) return conflict('兩邊都改過', theirs);

    const changes = { ...blank, ...built.values, review: mergeReview(target.ours.review as Review | null, built.base.review) };
    const row = { id: link.target_id, version: target.version };
    const update = async () => {
      const claimed = table === REGISTRATION ? undefined : await this.#claim();
      // 就診從鎖住之後只有這一包會改，所以用占住之後的版本。
      if (claimed && table === VISIT) row.version = claimed.version;
      if (table === REGISTRATION) await this.#changeRegistration(row, changes, target.ours);
      else await updateTarget(this.#trx, link.target_table, row, changes);
      return true;
    };
    if (built.piece.slot) {
      const visit = this.#visit;
      if (!await attempt(this.#trx, update, (code) => TAKEN.has(code))) {
        this.#visit = visit;
        return conflict('這個位置已經有別的，沒有更新', theirs);
      }
    } else await update();
    this.#written.push({ table: link.target_table, id: link.target_id, given: built.values });
    await accept();
  }

  async #changeRegistration(row: { id: string; version: number }, { patient_id: _patient, payer: _payer, visit_date, ...changes }: Json, ours: Json): Promise<void> {
    if (visit_date !== ours.visit_date) row.version = await correctRegistration(this.#trx, row, { visit_date: visit_date as Day });
    await importRegistration(this.#trx, row, { ...changes, review: changes.review && JSON.stringify(changes.review) } as never);
    this.#isReopened = ours.status === DONE && changes.status !== DONE;
  }

  /** 這邊那一筆已經不在了：來源又改過、或不見之後又出現的，列出來。第一次發現不在的，讀完之後一起問人。 */
  async #noteGone(item: Item, given: Built): Promise<void> {
    const link = item.known!.links.find((one) => one.target_table === given.piece.table && one.part === given.piece.part);
    if (!link || link.base['#set']) return;
    const old = core(link.base);
    const built = this.#sameAsBefore(given, old);
    // 底下的整組變了，記在掛號那一條。
    const sets = link.target_table === REGISTRATION ? await this.#buildSets(item) : undefined;
    const areSetsSame = !sets || this.#areSetsSame(item.known!, sets);
    const kept = keep(link.base, KEPT);
    const stored = storedSets(item.known!);
    if (isDeepStrictEqual(old, built.base) && areSetsSame && item.known!.missing_since === null) {
      // 不見之後又出現的，內容本來就一樣，照樣等人決定；其他的是來源又改回上次的樣子，不用再問。
      const isBack = isDeepStrictEqual(link.base['#theirs'], old) && !(sets && Object.values(stored).some((set) => set.theirs));
      if (!link.base['#changed'] || isBack) return;
      if (sets && kept['#sets']) kept['#sets'] = Object.fromEntries(Object.entries(stored).map(([name, { now }]) => [name, { now }]));
      return this.#setLink(link, { base: { ...old, ...kept }, ...(link.state === 'deleted_here_changed' && { state: 'deleted_here' }) });
    }
    if (sets && (kept['#sets'] || !areSetsSame)) {
      kept['#sets'] = Object.fromEntries([...new Set([...Object.keys(stored), ...sets.keys()])].map((name) => {
        const now = stored[name]?.now ?? [];
        const theirs = symbolsOf(this.#setAsBefore(sets.get(name) ?? [], now));
        return [name, isDeepStrictEqual(now, theirs) ? { now } : { now, theirs }];
      }));
    }
    const base = { ...old, ...kept, '#theirs': built.base, '#changed': true };
    if (link.state === 'deleted_here' || !isDeepStrictEqual(link.base, base)) await this.#setLink(link, { base, ...(link.state === 'deleted_here' && { state: 'deleted_here_changed' }) });
  }

  /** 來源那一列還在，但是不再有這一筆。 */
  async #remove(item: Item, link: KnownLink): Promise<void> {
    const old = core(link.base);
    const mine = await this.#compare(link, old, await this.#oldRefs(old));
    const isTaken = mine !== undefined && link.base['#take'] === mine.version;
    if (!mine || mine.isSame || isTaken) {
      // 資料庫會跟著刪的，裡面可能有人加的，所以底下還有東西就不刪。
      const isAlone = !mine || !await hasChildren(this.#trx, link.target_table, link.target_id);
      const visit = this.#visit;
      if (isAlone && await attempt(this.#trx, async () => {
        if (mine) await this.#claim();
        await this.#drop(item, link, mine?.version);
        return true;
      }, (code) => code === STILL_LINKED)) return;
      this.#visit = visit;
    }
    this.#note(item, labelOf({ table: link.target_table, part: link.part }), '來源沒有了，這邊改過或別的還連著');
    const base = { ...old, ...keep(link.base, KEPT), '#gone': true, ...(isTaken && { '#take': link.base['#take'] }) };
    if (link.state !== 'conflict' || !isDeepStrictEqual(link.base, base)) await this.#setLink(link, { base, state: 'conflict' });
  }

  /** 同一個編號換了人：這一包全部不動，不然新的人的電話與證號會寫進舊病歷。 */
  async #isOtherPerson(items: Item[]): Promise<boolean> {
    for (const item of items) {
      for (const piece of item.row.pieces) {
        const link = piece.identity.length ? item.known!.links.find((one) => one.target_table === piece.table && one.part === piece.part) : undefined;
        if (!link) continue;
        await this.#change(item, await this.#build(piece, item), link);
        if (link.base['#identity']) return true;
      }
    }
    return false;
  }

  async #savePieces(items: Item[]): Promise<void> {
    if (await this.#isOtherPerson(items)) return;
    const held = new Set<Item>();
    for (const item of items) {
      const reason = await this.#patientProblem(item);
      if (!reason) continue;
      held.add(item);
      if (!item.known!.links.length || !await this.#isSourceSame(item)) this.#keep(item, '整列', reason);
    }
    items = items.filter((item) => !held.has(item));
    const wanted = new Map(items.map((item) => [item, new Set(item.row.pieces.map((piece) => pieceKey(piece.table, piece.part)))]));
    for (const item of [...items].reverse()) {
      for (const link of [...item.known!.links].reverse()) {
        if (!link.base['#set'] && !this.#newLinks.includes(link) && !wanted.get(item)!.has(pieceKey(link.target_table, link.part))) await this.#remove(item, link);
      }
    }
    for (const item of items) {
      for (const piece of item.row.pieces) {
        // 掛號另外先存；整組的最後才存。
        if (piece.set || (this.#pack.visit && piece.table === REGISTRATION)) continue;
        const built = await this.#build(piece, item);
        for (const [name, reason] of Object.entries(built.notes)) this.#note(item, name, reason);
        const link = item.known!.links.find((one) => one.target_table === piece.table && one.part === piece.part);
        if (link && this.#newLinks.includes(link)) continue;
        if (link) await this.#change(item, built, link);
        else await this.#create(item, built);
      }
    }
  }

  // ---- 就診 ----

  #registrationPiece(): { item: Item; piece: Piece; link: KnownLink | undefined } {
    const item = this.#items[0]!;
    const piece = item.row.pieces.find(({ table }) => table === REGISTRATION);
    if (item.row.state === 'linked' && (!piece || !item.row.pieces.some(({ table }) => table === VISIT))) throw new FormatProblem('就診的那一包，第一列要有掛號與就診');
    return { item, piece: piece!, link: item.known?.links.find(({ target_table }) => target_table === REGISTRATION) };
  }

  /** 這次就診現在不能動的原因；新的列都先待處理。 */
  async #holdVisit(): Promise<Hold | undefined> {
    if (!this.#pack.visit) return undefined;
    const { item, piece, link } = this.#registrationPiece();
    if (item.row.state !== 'linked') return { reason: link ? '來源的掛號現在不能轉' : item.row.reason! };
    const { patient_id } = piece.refs;
    if (!patient_id) throw new FormatProblem('掛號沒有寫是哪一位病人');
    if (link && (await this.#resolve({ row: 0, target: REGISTRATION, part: link.part, missing: 'blank' })).id === undefined) return { reason: '這邊已經刪掉那次掛號', isGone: true };
    const patient = await this.#resolve(patient_id);
    if (patient.id === undefined) return { reason: '對不到病人' };
    const reason = this.#whyNotPatient(patient_id, patient.isOtherPerson);
    if (reason) return { reason };
    if (link) return undefined;
    const patient_ids = await samePersonIds(this.#trx, patient.id);
    const same = await registrationsOn(this.#trx, { patient_ids, payer: piece.values.payer as 'nhi' | 'self', visit_date: piece.values.visit_date as Day });
    const linked = await linkedTargets(this.#trx, REGISTRATION, same);
    return same.some((id) => !linked.has(id)) ? { reason: '這邊同一天已經有一筆沒有來源的掛號，先確認是不是同一次' } : undefined;
  }

  async #saveVisitPack(items: Item[]): Promise<void> {
    const { item, piece, link } = this.#registrationPiece();
    const built = await this.#build(piece, item);
    let registrationId: string;
    if (link) {
      registrationId = link.target_id;
      // 先鎖住再讀：從這裡到存完，沒有人能改這次就診或在底下加東西。順序和 visit-flow.ts 一樣，先掛號、後就診。
      await lockRegistration(this.#trx, registrationId);
      const visit = await lockVisit(this.#trx, registrationId);
      if (!visit) throw new ChangedError();
      this.#visitVersion = visit.version;
      await this.#change(item, built, link);
      if (link.base['#manual']) {
        // 病人或健保、純自費兩邊不同：底下的照來源改會寫錯病歷，等人更正。
        for (const one of items) if (one !== item) this.#note(one, '這一包', '那次掛號要先在這邊更正');
        return;
      }
      this.#isOursSelf = visit.payer === 'self' && piece.values.payer === 'nhi';
    } else {
      registrationId = await register(this.#trx, { ...built.values, imported: true, review: orNull(built.base.review) } as unknown as NewRegistration);
      this.#written.push({ table: REGISTRATION, id: registrationId, given: built.values });
      this.#insert(item, built, registrationId);
    }
    this.#visitId = await visitIdOf(this.#trx, registrationId);
    if (!link) {
      // 掛號時一起建立了空白的就診：更新那一筆。
      this.#isNewVisit = true;
      const visit = await this.#build(item.row.pieces.find(({ table }) => table === VISIT)!, item);
      const { id, version } = (await this.#claim())!;
      if (visit.blocked) throw new FormatProblem('就診連到的，對不到時不能整筆待處理');
      if (Object.keys(visit.values).length > 1 || orNull(visit.base.review)) await updateTarget(this.#trx, VISIT, { id, version }, { ...visit.values, review: orNull(visit.base.review) });
      this.#written.push({ table: VISIT, id, given: visit.values });
      this.#insert(item, visit, id);
    }
    const rebuild = await this.#clearSets(item);
    await this.#savePieces(items);
    await this.#fillSets(item, rebuild);
    await this.#flush();
    if (this.#isReopened && isBlank(item.row.pieces.find(({ table }) => table === VISIT)!.values.completed_at)) await setCompleted(this.#trx, registrationId, false);
    await this.#visit?.check();
  }

  /** 整組有變的：沒人動過就先全部刪掉，等處方存好再重建；有人動過就整組不動。 */
  async #clearSets(item: Item): Promise<Map<string, Built[]>> {
    const registration = item.known!.links.find(({ target_table }) => target_table === REGISTRATION)!;
    const stored = structuredClone(storedSets(item.known!));
    const incoming = await this.#buildSetsAhead(item);
    const rebuild = new Map<string, Built[]>();
    for (const name of new Set([...Object.keys(stored), ...incoming.keys()])) {
      const set: SetState = stored[name] ?? { now: [] };
      const next = this.#setAsBefore(incoming.get(name) ?? [], set.now);
      const symbols = symbolsOf(next);
      if (isDeepStrictEqual(set.now, symbols)) {
        if (set.theirs || set.take) stored[name] = { now: set.now };
        continue;
      }
      const links = item.known!.links.filter((link) => link.base['#set'] === name);
      const here = this.#isNewVisit ? [] : await rowsOfSet(this.#trx, this.#visitId, links, symbols);
      const extras = here.filter(({ link }) => !link);
      let isUntouched = extras.length === 0 && here.length === links.length;
      for (const link of links) isUntouched &&= (await this.#compare(link, core(link.base), await this.#oldRefs(link.base)))!.isSame;
      const isTaken = set.take !== undefined && isDeepStrictEqual(set.take, versionsOf(here));
      // 處方因為人改過而不動的，連著它的費用也不能換，不然一邊是健保、一邊是自費。
      const stuck: string[] = [];
      for (const symbol of new Set([...links.map((link) => link.base), ...next.map(({ base }) => base)].flatMap((base) => Object.values((base['#refs'] ?? {}) as Record<string, string | null>)))) {
        if (symbol) stuck.push(...await this.#stuckWith(symbol));
      }
      const isRefused = this.#isOursSelf && next.some(({ piece }) => isInsured(piece));
      if (stuck.length || isRefused || (!isUntouched && !isTaken && !(extras.length === 0 && await this.#isSameSet(links, next)))) {
        this.#note(item, name, isRefused ? ONLY_SELF : set.take ? '決定之後這邊又改過，整組不動' : '這一組或連著的處方兩邊都改過，整組不動');
        stored[name] = { now: set.now, theirs: symbols };
        for (const symbol of stuck) {
          this.#stuck.add(symbol);
          this.#frozen.set(symbol, setId(registration, name));
        }
        for (const link of links) for (const symbol of Object.values((link.base['#refs'] ?? {}) as Record<string, string | null>)) if (symbol) this.#frozen.set(symbol, setId(registration, name));
        continue;
      }
      if (here.length) await this.#claim();
      for (const link of links) await this.#drop(item, link, here.find((row) => row.link === link)?.version);
      for (const row of extras) await deleteTarget(this.#trx, row.table, row);
      rebuild.set(name, next);
      stored[name] = { now: symbols };
    }
    await this.#keepSets(registration, stored);
    return rebuild;
  }

  /** 處方還沒存，連到同一包的先當成會在：不會在的，存完重建時才知道。 */
  async #buildSetsAhead(item: Item): Promise<Map<string, Built[]>> {
    const sets = await this.#buildSets(item);
    for (const builts of sets.values()) {
      for (const built of builts) {
        for (const [column, ref] of Object.entries(built.piece.refs)) {
          const local = ref.row === undefined ? undefined : this.#items[ref.row];
          if (built.base['#refs'][column] !== null || !local || local.isAmbiguous || local.row.state !== 'linked') continue;
          const link = local.known!.links.find((one) => one.target_table === ref.target && one.part === ref.part);
          const piece = local.row.pieces.find((one) => one.table === ref.target && one.part === ref.part);
          if (!link && piece && !(await this.#build(piece, local)).blocked) built.base['#refs'][column] = symbolOf(local.row.table, local.key, ref.target, ref.part);
        }
      }
    }
    return sets;
  }

  /** 人已經照來源改好了：一筆對一筆，內容都一樣。 */
  async #isSameSet(links: KnownLink[], next: Built[]): Promise<boolean> {
    if (links.length !== next.length) return false;
    const left = [...links];
    for (const { piece, base, values } of next) {
      const refs = Object.fromEntries(Object.keys(piece.refs).map((column) => [column, values[column]]));
      let at = -1;
      for (const [index, link] of left.entries()) {
        if (link.target_table === piece.table && (await this.#compare(link, base, refs))?.isSame) {
          at = index;
          break;
        }
      }
      if (at < 0) return false;
      left.splice(at, 1);
    }
    return true;
  }

  async #fillSets(item: Item, rebuild: Map<string, Built[]>): Promise<void> {
    const registration = item.known!.links.find(({ target_table }) => target_table === REGISTRATION)!;
    const stored = structuredClone(storedSets(item.known!));
    for (const [name, builts] of rebuild) {
      const saved: Built[] = [];
      for (const { piece } of builts) {
        const built = await this.#build(piece, item);
        for (const [note, reason] of Object.entries(built.notes)) this.#note(item, note, reason);
        await this.#create(item, built);
        saved.push(built);
      }
      stored[name] = { now: symbolsOf(saved) };
    }
    // 沒重建的，連不到的說明要留著。
    for (const [name, builts] of await this.#buildSets(item)) if (!rebuild.has(name)) for (const { notes } of builts) for (const [note, reason] of Object.entries(notes)) this.#note(item, note, reason);
    await this.#keepSets(registration, stored);
  }

  async #keepSets(link: KnownLink, sets: Record<string, SetState>): Promise<void> {
    const base = { ...link.base, ...(Object.keys(sets).length && { '#sets': sets }) };
    if (isDeepStrictEqual(base, link.base)) return;
    await this.#setLink(link, { base });
  }

  /** 寫完讀回來，要和換好的完全相同；不同就整包退回。 */
  async #verify(): Promise<void> {
    for (const [table, rows] of Map.groupBy(this.#written, ({ table }) => table)) {
      const found = await compareRows(this.#trx, table, rows.map(({ id, given }) => ({ id, given: Object.fromEntries(Object.entries(given).filter(([name]) => name !== 'review')) })));
      for (const { id, given } of rows) {
        const row = found.get(id);
        const wrong = Object.keys(given).filter((name) => name !== 'review' && !isDeepStrictEqual(row?.ours[name], row?.given[name]));
        if (!row || wrong.length) throw new ReadBackProblem(`${table} 存進去的和換好的不同：${wrong.join('、')}`);
      }
    }
  }
}

const orNull = (review: Review) => (Object.keys(review).length ? review : null);
const keep = (base: Json, names: string[]) => Object.fromEntries(names.filter((name) => name in base).map((name) => [name, base[name]]));
const symbolsOf = (builts: Built[]): Json[] => builts.map(({ piece, base }) => ({ table: piece.table, part: piece.part, base }));
const sentOf = (row: KnownRow) => (row.links.find((link) => '#sent' in link.base)?.base['#sent'] ?? []) as string[];
const setId = (registration: KnownLink, name: string) => `${registration.id}:${name}`;
const storedSets = (row: KnownRow) => (row.links.find(({ target_table }) => target_table === REGISTRATION)?.base['#sets'] ?? {}) as Record<string, SetState>;

/** 送進來的內容不合約定：是讀來源的程式寫錯了，整輪停下來。訊息不帶內容。 */
export class FormatProblem extends Error {
  override name = 'FormatProblem';
}
/** 可能會弄錯人：這一包先不存，等人確認。 */
export class UnsureProblem extends Error {
  override name = 'UnsureProblem';
}
export class ReadBackProblem extends Error {
  override name = 'ReadBackProblem';
}

interface RowOfSet {
  table: string;
  id: string;
  version: number;
  /** 沒有的是人在這邊加的。 */
  link: KnownLink | undefined;
}
/** 這一組現在在這邊的每一筆，連同人在同一張表加的；連到別組的不算。 */
async function rowsOfSet(trx: DatabaseTransaction, visitId: string, links: KnownLink[], next: Json[]): Promise<RowOfSet[]> {
  const found: RowOfSet[] = [];
  for (const table of [...new Set([...links.map((link) => link.target_table), ...next.map((one) => one.table as string)])].sort()) {
    const rows = await rowsOfVisit(trx, table, visitId);
    const linked = await linkedTargets(trx, table, rows.map(({ id }) => id));
    for (const row of rows) {
      const link = links.find((one) => one.target_table === table && one.target_id === row.id);
      if (link || !linked.has(row.id)) found.push({ table, ...row, link });
    }
  }
  return found;
}
const versionsOf = (rows: RowOfSet[]) => rows.map(({ table, id, version }) => `${table} ${id} ${version}`);

/** 使用者決定兩邊都改過的要怎麼辦：一次只決定這一條，或 set 指的那一整組。
 *  ours 以這邊為準：之後拿來源現在的內容當「上次」。theirs 以來源為準：記下這邊現在是第幾版，下一輪轉的時候才改；到時候又有人改過就重新問。 */
export async function decide(trx: DatabaseTransaction, { link, siblings, isMissing }: { link: KnownLink; siblings: KnownLink[]; isMissing: boolean }, set: string | undefined, choice: 'ours' | 'theirs'): Promise<string | undefined> {
  if (isMissing && choice === 'theirs') return '來源已經沒有這一列了，只能以這邊為準';
  if (set !== undefined) return decideSet(trx, link, siblings, set, choice);
  if (link.base['#identity']) return '來源的這個編號可能換了人，不能這樣決定';
  if (link.base['#manual']) return '要先在這邊更正那次掛號的病人或健保、純自費；改成和來源一樣，下一輪就恢復正常';
  if (link.base['#with'] && !isMissing) return `這一條跟著 ${link.base['#with'] as string} 那一組一起決定`;
  const theirs = link.base['#theirs'] as Json | undefined;
  if (link.state === 'deleted_here_changed') {
    if (choice === 'theirs') return '這邊已經刪掉了，要放回來請自己補建，再選以這邊為準';
    const kept = keep(link.base, KEPT);
    if (kept['#sets']) kept['#sets'] = Object.fromEntries(Object.entries(kept['#sets'] as Record<string, SetState>).map(([name, { now, theirs: next }]) => [name, { now: next ?? now }]));
    await changeLink(trx, link, { base: { ...(theirs ?? core(link.base)), ...kept }, state: 'deleted_here' });
    return undefined;
  }
  if (link.state !== 'conflict') return '這一條沒有在等決定';
  if (link.base['#self'] && choice === 'theirs') return ONLY_SELF;
  if (link.base['#fixed'] && choice === 'theirs') return '這邊更正過這次掛號的病人或健保、純自費，不能整筆以來源為準；真的要照來源，先在這邊更正回去';
  // 來源已經沒有這一筆：留著，從此是這邊自己的。
  if (choice === 'ours' && link.base['#gone']) await dropLink(trx, link);
  else await settle(trx, link, choice);
  return undefined;
}

async function settle(trx: DatabaseTransaction, link: KnownLink, choice: 'ours' | 'theirs'): Promise<void> {
  if (choice === 'ours') return changeLink(trx, link, { base: { ...(link.base['#theirs'] as Json), ...keep(link.base, KEPT) }, state: 'ok' });
  const row = (await compareRows(trx, link.target_table, [{ id: link.target_id, given: {} }])).get(link.target_id);
  if (row) await changeLink(trx, link, { base: { ...link.base, '#take': row.version } });
}

async function decideSet(trx: DatabaseTransaction, registration: KnownLink, siblings: KnownLink[], name: string, choice: 'ours' | 'theirs'): Promise<string | undefined> {
  const sets = structuredClone((registration.base['#sets'] ?? {}) as Record<string, SetState>);
  const set = Object.hasOwn(sets, name) ? sets[name]! : undefined;
  if (!set?.theirs || !['ok', 'conflict'].includes(registration.state) || registration.base['#changed']) return '這一組沒有在等決定';
  if (choice === 'ours') sets[name] = { now: set.theirs };
  else {
    const visitId = await visitIdOf(trx, registration.target_id);
    sets[name] = { ...set, take: versionsOf(await rowsOfSet(trx, visitId, siblings.filter((link) => link.base['#set'] === name), set.theirs)) };
  }
  // 連著的處方一起決定，金額和處方才對得起來。
  for (const { link, isMissing } of await linksWith(trx, setId(registration, name))) await settle(trx, link, isMissing ? 'ours' : choice);
  await changeLink(trx, registration, { base: { ...registration.base, '#sets': sets } });
  return undefined;
}
