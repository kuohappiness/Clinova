// 轉入舊系統的資料：讀來源的程式 | pnpm import-rows [--allow-missing] [--accept-deleted] [--no-merge]
// 兩邊都改過的由人決定：pnpm import-rows --keep-ours <編號>，或 --take-source <編號>
// 說明：docs/tasks/import-rows.md。要先啟動過主程式，資料表才建好；連線設定和主程式一樣從環境變數讀。
import { hostname } from 'node:os';
import { parseArgs } from 'node:util';
import { openDatabase, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { loadConfig } from './config.ts';
import { decideLink, importRows, ImportStopped, type RunReport } from './importing/run.ts';

/** 一行一行讀。不用 readline：它把 U+2028 也當成換行，內容裡有的話會切壞。 */
async function* linesOf(input: AsyncIterable<Buffer>): AsyncGenerator<string, void> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let rest = '';
  for await (const chunk of input) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = parts.pop()!;
    yield* parts;
  }
  // 最後一行沒有換行：來源寫到一半斷了。交出去，由讀 JSON 的那一段說不完整。
  rest += decoder.decode();
  if (rest) yield rest;
}

const STATES = { ok: '正常', conflict: '兩邊都改過，等人決定', deleted_here: '這邊刪掉了', deleted_here_changed: '這邊刪掉後來源又改過，等人決定' };
const ROW_STATES = { linked: '轉好了', pending: '待處理', later: '等之後的階段', skipped: '不轉' };

function textOf({ problems, counts, reasons, links, changed, waiting, waitingCount, kept, keptCount, merge }: RunReport): string {
  const all = Object.values(links).reduce((sum, count) => sum + count, 0);
  return [
    ...Object.entries(counts).map(([table, { linked, pending, later, skipped, missing, unresolved }]) =>
      `${table}：轉好 ${linked}（${unresolved} 列還有沒轉完的）＋待處理 ${pending}＋之後 ${later}＋不轉 ${skipped}；來源已經找不到 ${missing}`),
    ...reasons.map(({ source_table, state, reason, count }) => `  ${source_table} ${ROW_STATES[state]} ${count} 列：${reason}`),
    `對照 ${all} 條：${Object.entries(STATES).map(([state, name]) => `${name} ${links[state] ?? 0}`).join('、')}`,
    ...(keptCount ? [`轉好的有 ${keptCount} 列，來源變了但沒有更新到${keptCount > kept.length ? `，先列 ${kept.length} 列` : ''}。這裡的編號不能拿來決定，原因排除後下一輪會自己再試：`] : []),
    ...kept.map(({ id, source_table, reason }) => `  對照 ${id}：${source_table}：${reason}`),
    ...(waitingCount ? [`等人決定的 ${waitingCount} 件${waitingCount > waiting.length ? `，先列 ${waiting.length} 件` : ''}：`] : []),
    ...waiting.map(({ id, target_table, part, set, state }) => `  ${id}：${set === null ? target_table + (part && `（${part}）`) : `整組「${set}」`} ${STATES[state as keyof typeof STATES]}`),
    ...Object.entries(changed).filter(([, { count }]) => count).map(([table, { count, more }]) => `${table}：這邊改過 ${count} 筆，比上一輪多 ${more} 筆`),
    ...(merge ? [`合併 ${merge.merged} 份病歷；要核對、沒有合併的 ${merge.unclear} 組；併在一起、證號已經不同的 ${merge.apart} 份`] : []),
    problems.length ? `這一輪沒有做完：\n${problems.map((problem) => `  ${problem}`).join('\n')}` : '這一輪做完了，筆數對得上',
  ].join('\n');
}

function databaseUrl(): string {
  try {
    return loadConfig(process.env).DATABASE_URL;
  } catch (error) {
    throw new ImportStopped((error as Error).message); // 只有環境變數的名稱
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    'allow-missing': { type: 'boolean' }, 'accept-deleted': { type: 'boolean' }, 'no-merge': { type: 'boolean' }, 'keep-ours': { type: 'string' }, 'take-source': { type: 'string' },
  } });
  const id = values['keep-ours'] ?? values['take-source'];
  if (id !== undefined && (!/^[1-9]\d{0,17}(:.+)?$/.test(id) || Object.keys(values).length > 1)) throw new ImportStopped('一次決定一件，寫清單上的編號，不和別的參數一起用');
  const db = openDatabase(databaseUrl(), () => {});
  const actor = { account: SYSTEM_ACCOUNT_ID, host: hostname() };
  try {
    if (id !== undefined) {
      await decideLink(db, actor, id, values['keep-ours'] ? 'ours' : 'theirs');
      console.log(values['keep-ours'] ? '記下了：以這邊為準' : '記下了：以來源為準，下一輪轉的時候改');
      return;
    }
    const report = await importRows(db, actor, linesOf(process.stdin), { allowMissing: values['allow-missing'], acceptDeleted: values['accept-deleted'], noMerge: values['no-merge'] });
    console.log(textOf(report));
    if (report.problems.length) process.exitCode = 2;
  } finally {
    await db.destroy();
  }
}

try {
  await main();
} catch (error) {
  const { code, name, message } = error as Error & { code?: string };
  // 資料庫的錯誤可能帶著連線或那一列的內容，只印代碼。
  if (code === '3F000' || code === '42P01') console.error('資料表還沒建好：先啟動一次主程式（pnpm start）');
  else if (error instanceof ImportStopped || code?.startsWith('ERR_PARSE_ARGS')) console.error(message);
  else if (code) console.error(`沒有完成（${code}）。再跑一次沒關係，已經轉好的不會重複`);
  else console.error(`沒有完成（${name}）`);
  process.exitCode = 1;
}
