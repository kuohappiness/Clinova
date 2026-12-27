// 匯入官方的代碼檔（docs/tasks/code-files.md）。整批在一次交易裡：不是全部進去，就是一筆都不動。
import { createHash } from 'node:crypto';
import { type Actor, type Day, saveAs, updateRow } from '@clinova/database';
import { type Kysely, sql, type Transaction } from 'kysely';
import { FileProblem, parseCsv } from './csv.ts';
import { type CodePlan, type FileFacts, findOverlap, isOpen, periodOf, planCode, type Stored } from './plan.ts';
import { RowProblem, type Segment, type Source, type SourceName, SOURCES } from './sources.ts';
import type { CodesTables } from './tables.ts';

export interface ImportOptions {
  source: SourceName;
  bytes: Uint8Array;
  /** 官方標示的更新日期。比已經匯入的舊就不收，免得新的價格被改回去。 */
  date: Day;
  /** 最少要有幾列；不給就是上次的九成（第一次是平常的九成）。 */
  minRows?: number;
}

/** 檔裡的每一列剛好算進 added、unchanged、updated、rejected 其中一個。 */
export interface ImportReport {
  title: string;
  rows: number;
  added: number;
  unchanged: number;
  updated: number;
  /** 以下每一項一句，給人看。 */
  rejected: string[];
  /** 舊的那一段補上最後一天。 */
  ended: string[];
  /** 也補了最後一天，但從來沒有在那一段生效之後的檔裡看到過：可能是官方改期或取消，要核對。 */
  unconfirmed: string[];
  /** 不知道從哪天開始的那一段填上起日。 */
  started: string[];
  /** 官方更正：起日相同，價格或原本寫的迄日不同。 */
  corrected: string[];
  /** 還有效或還沒生效、檔裡卻沒有的。 */
  missing: string[];
}

interface Row {
  /** 檔裡的第幾列，標題是第 1 列。 */
  number: number;
  segment: Segment;
}

interface FileContent {
  rows: number;
  codes: Map<string, Row[]>;
  /** 有一列看不懂的代碼 → 那一列與原因。其他列也不收：少了一段再去比對，會把期間接錯。 */
  broken: Map<string, string>;
}

function readFile(source: Source, bytes: Uint8Array, rejected: string[]): FileContent {
  const [header, ...records] = parseCsv(bytes);
  if (header?.length !== source.header.length || source.header.some((name, at) => name !== header[at])) throw new FileProblem(`第一列的標題和「${source.title}」不一樣：拿錯檔，或官方改了欄位`);
  const columns = new Map(source.header.map((name, at) => [name, at]));
  const codes = new Map<string, Row[]>();
  const broken = new Map<string, string>();
  for (const [index, record] of records.entries()) {
    const number = index + 2;
    if (record.length !== source.header.length) throw new FileProblem(`第 ${number} 列有 ${record.length} 欄，應該是 ${source.header.length} 欄`);
    try {
      const segment = source.read((name) => {
        const at = columns.get(name);
        if (at === undefined) throw new Error(`標題裡沒有 ${name}`);
        return record[at]!;
      });
      const rows = codes.get(segment.code);
      if (rows) rows.push({ number, segment });
      else codes.set(segment.code, [{ number, segment }]);
    } catch (error) {
      if (!(error instanceof RowProblem)) throw error;
      rejected.push(`第 ${number} 列：${error.message}`);
      // 代碼自己寫壞的（多了空白、小寫），也要對得到正常的那幾列。
      broken.set(source.codeOf(record[columns.get(source.codeColumn)!]!.trim().toUpperCase()), `同一個代碼的第 ${number} 列有問題`);
    }
  }
  return { rows: records.length, codes, broken };
}

export async function importCodeFile(db: Kysely<CodesTables>, actor: Actor, { source: name, bytes, date, minRows }: ImportOptions): Promise<ImportReport> {
  const source: Source = SOURCES[name];
  const report: ImportReport = { title: source.title, rows: 0, added: 0, unchanged: 0, updated: 0, rejected: [], ended: [], unconfirmed: [], started: [], corrected: [], missing: [] };
  const { rows, codes, broken } = readFile(source, bytes, report.rejected);
  report.rows = rows;

  return saveAs(db, actor, async (trx) => {
    // 兩個人同時匯入：後面的等前面的做完再比對。
    await sql`lock table codes.file in share row exclusive mode`.execute(trx);
    const last = await trx.selectFrom('codes.file').select(['file_date', 'row_count']).where('title', '=', source.title).orderBy('file_date', 'desc').limit(1).executeTakeFirst();
    if (last?.file_date && date < last.file_date) throw new FileProblem(`這個檔（${date}）比已經匯入的（${last.file_date}）舊`);
    const least = minRows ?? Math.ceil((last?.row_count ?? source.usualRows) * 0.9);
    if (rows < least) throw new FileProblem(`只有 ${rows} 列，至少要有 ${least} 列：檔案可能不完整`);
    if (!codes.size) throw new FileProblem(`沒有一列收得進來：拿錯檔，或官方改了寫法。${report.rejected[0]}`);

    const stored = await readStored(trx, source);
    const facts: FileFacts = { complete: source.complete, date };
    const plans: CodePlan[] = [];
    for (const [code, found] of codes) {
      const problem = broken.get(code);
      const plan = problem ? { conflict: problem } : planFound(source, stored.get(code) ?? [], found, facts);
      if ('conflict' in plan) {
        for (const { number } of found) report.rejected.push(`第 ${number} 列：${code} ${plan.conflict}`);
        continue;
      }
      plans.push(plan);
      report.added += plan.add.length;
      report.updated += plan.update.length;
      report.unchanged += plan.unchanged;
      for (const list of ['ended', 'unconfirmed', 'started', 'corrected', 'missing'] as const) report[list].push(...plan[list]);
    }
    for (const [code, segments] of stored) {
      if (codes.has(code) || broken.has(code)) continue;
      for (const segment of segments) if (isOpen(segment, date) && isOwned(source, segment)) report.missing.push(`${code} ${periodOf(segment)}`);
    }

    const file_id = await recordFile(trx, source, { title: source.title, file_date: date, sha256: createHash('sha256').update(bytes).digest('hex'), row_count: rows });
    // 先讓出期間，再改、再加，中間才不會和自己重疊。
    for (const { stored: row, changes } of plans.flatMap(({ adjust }) => adjust)) await updateRow(trx, source.table, row, changes);
    for (const { stored: row, changes } of plans.flatMap(({ update }) => update)) await updateRow(trx, source.table, row, { ...changes, file_id });
    for (const row of plans.flatMap(({ confirm }) => confirm)) await updateRow(trx, source.table, row, { file_id });
    const added = plans.flatMap(({ add }) => add).map(({ values, ...period }) => ({ file_id, ...period, ...values }));
    for (let at = 0; at < added.length; at += CHUNK) await trx.insertInto(source.table).values(added.slice(at, at + CHUNK) as never).execute();
    return report;
  });
}

/** 一句最多 65,535 個參數；欄位最多的表一筆 15 個。 */
const CHUNK = 2_000;

const isOwned = (source: Source, { values }: Segment) => Object.entries(source.owns).every(([column, value]) => values[column] === value);

function planFound(source: Source, stored: Stored[], found: Row[], facts: FileFacts): CodePlan | { conflict: string } {
  const overlap = findOverlap(found.map(({ number, segment }) => ({ number, valid_from: segment.valid_from, valid_to: segment.valid_to })));
  if (overlap) return { conflict: `的期間在檔裡重疊：第 ${overlap.map(({ number }) => number).join('、')} 列` };
  if ('kind' in source.owns && stored.some((segment) => !isOwned(source, segment))) return { conflict: '已經是別種項目的代碼' };
  return planCode(stored, found.map(({ segment }) => segment), facts);
}

async function readStored(trx: Transaction<CodesTables>, source: Source): Promise<Map<string, Stored[]>> {
  // 診斷碼各種分開算；健保項目的代碼不分種類，院所會換特約類別，都要全部拿來比。
  const rows = source.table === 'codes.diagnosis'
    ? await trx.selectFrom('codes.diagnosis').selectAll().where('kind', '=', source.owns.kind as 'icd10cm').execute()
    : await trx.selectFrom(source.table as 'codes.nhi_item').selectAll().execute();
  const files = new Map((await trx.selectFrom('codes.file').select(['id', 'file_date']).where('kind', '!=', 'legacy').execute()).map(({ id, file_date }) => [id, file_date]));
  const stored = new Map<string, Stored[]>();
  for (const { id, version, code, valid_from, valid_to, ...values } of rows) {
    const segment: Stored = { id, version, seen: files.get(values.file_id) ?? null, code, valid_from, valid_to, values: values as unknown as Segment['values'] };
    const segments = stored.get(code);
    if (segments) segments.push(segment);
    else stored.set(code, [segment]);
  }
  return stored;
}

/** 內容一樣的檔只記一次；官方換了日期、內容沒變時，把日期往後移。 */
async function recordFile(trx: Transaction<CodesTables>, { fileKind }: Source, file: { title: string; file_date: Day; sha256: string; row_count: number }): Promise<string> {
  const known = await trx.selectFrom('codes.file').select(['id', 'version', 'file_date']).where('kind', '=', fileKind).where('sha256', '=', file.sha256).executeTakeFirst();
  if (!known) return (await trx.insertInto('codes.file').values({ kind: fileKind, ...file }).returning('id').executeTakeFirstOrThrow()).id;
  if (known.file_date !== file.file_date) await updateRow(trx, 'codes.file', known, { file_date: file.file_date });
  return known.id;
}
