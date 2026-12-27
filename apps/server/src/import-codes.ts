// 匯入官方的代碼檔：pnpm import-codes <哪一種> <檔案> --date 2026-12-27 [--min-rows 100]
// 說明：docs/tasks/code-files.md〈怎麼用〉。要先啟動過主程式，資料表才建好；連線設定和主程式一樣從環境變數讀。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { FileProblem, importCodeFile, type ImportReport, type SourceName, SOURCES } from '@clinova/codes/server';
import { asDay, openDatabase, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { loadConfig } from './config.ts';

const LISTS = {
  rejected: '不收的',
  corrected: '官方更正的',
  unconfirmed: '補上最後一天、但可能是官方改期或取消的（請核對）',
  ended: '補上最後一天的',
  started: '填上起日的',
  missing: '還有效或還沒生效、檔裡卻沒有的（沒有刪）',
} satisfies Partial<Record<keyof ImportReport, string>>;
const SHOWN = 10;

/** 用法不對；訊息直接給人看。 */
class UsageProblem extends Error {}

function readOptions() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { date: { type: 'string' }, 'min-rows': { type: 'string' } } });
  const [source, file, ...extra] = positionals;
  if (!source || !Object.hasOwn(SOURCES, source) || !file || extra.length || !values.date) {
    throw new UsageProblem(`用法：pnpm import-codes <哪一種> <檔案> --date <官方標示的更新日期>\n哪一種：\n${Object.entries(SOURCES).map(([name, { title, page }]) => `  ${name}  ${title}  ${page}`).join('\n')}`);
  }
  const date = asDay(values.date);
  // 日期打成未來的話，之後真正的檔都會被當成舊的。
  const isReal = !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
  if (!isReal || date > new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' })) throw new UsageProblem('--date 不能是未來，也要真的有那一天');
  const minRows = values['min-rows'];
  if (minRows !== undefined && !/^[1-9]\d*$/.test(minRows)) throw new UsageProblem('--min-rows 要是 1 以上的整數');
  return { source: source as SourceName, file, date, ...(minRows && { minRows: Number(minRows) }) };
}

const summary = ({ title, rows, added, unchanged, updated, rejected }: ImportReport) =>
  `${title}：檔裡 ${rows} 列＝新增 ${added}＋沒變 ${unchanged}＋更新 ${updated}＋不收 ${rejected.length}`;
const listsOf = (report: ImportReport, limit: number) => Object.entries(LISTS).flatMap(([key, name]) => {
  const items = report[key as keyof typeof LISTS];
  return items.length ? [`${name} ${items.length} 筆`, ...items.slice(0, limit).map((item) => `  ${item}`), ...(items.length > limit ? ['  …'] : [])] : [];
});

/** 先建好存清單的檔再匯入：匯入之後才發現存不了，重跑時已經沒有變動，更正了什麼就看不到了。 */
function createReport(source: string): string {
  const path = join('data', `import-codes-${source}-${new Date().toISOString().replace(/[:.]/g, '')}.txt`);
  try {
    mkdirSync('data', { recursive: true });
    writeFileSync(path, '', { flag: 'wx' });
  } catch (error) {
    throw new UsageProblem(`沒有匯入：清單存不進 data/（${(error as NodeJS.ErrnoException).code}）`);
  }
  return path;
}

async function main(): Promise<void> {
  const { file, ...options } = readOptions();
  const { DATABASE_URL } = loadConfig(process.env);
  const bytes = readFileSync(file);
  const path = createReport(options.source);
  const db = openDatabase(DATABASE_URL, () => {});
  let report: ImportReport;
  try {
    report = await importCodeFile(db.withTables(), { account: SYSTEM_ACCOUNT_ID, host: hostname() }, { ...options, bytes });
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  } finally {
    await db.destroy();
  }
  const text = (limit: number) => [summary(report), ...listsOf(report, limit)].join('\n');
  if (report.rejected.length) process.exitCode = 2;
  try {
    writeFileSync(path, `${text(Infinity)}\n`);
  } catch (error) {
    // 已經匯入了，重跑看不到這次改了什麼：全部印出來。
    console.log(text(Infinity));
    console.error(`已經匯入，但清單存不進 ${path}（${(error as NodeJS.ErrnoException).code}），請自己留下上面的內容`);
    return;
  }
  console.log(`${text(SHOWN)}\n完整的清單：${path}`);
}

try {
  await main();
} catch (error) {
  const { code, message } = error as Error & { code?: string };
  // 資料庫的錯誤可能帶著連線的內容，只印代碼。
  if (error instanceof UsageProblem || error instanceof RangeError) console.error(message);
  else if (error instanceof FileProblem) console.error(`整批不匯入，資料庫沒有動：${message}`);
  else if (code === '3F000' || code === '42P01') console.error('資料表還沒建好：先啟動一次主程式（pnpm start）');
  else if (code?.startsWith('ERR_PARSE_ARGS')) console.error(message);
  else if (code) console.error(`沒有完成（${code}）。再跑一次沒關係，已經匯入的不會重複`);
  else console.error(message);
  process.exitCode = 1;
}
