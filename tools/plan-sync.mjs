// 計畫書同步：從規格的狀態算出計畫書（docs/plans/master-plan.md）每個任務與階段的狀態，
// 再從計畫書產生功能地圖（docs/feature-map.md）的〈里程碑〉表；儀表板讀這兩份，不用另外維護（docs/decisions/D-006.md）。
// 用法：node tools/plan-sync.mjs           重寫計畫書的狀態與功能地圖的〈里程碑〉
//       node tools/plan-sync.mjs --check   只比對、不寫檔：對不上 exit 1（給 CI）
//
// 任務的狀態：
//   - 「依據」以連到規格的連結開頭（docs/tasks/、docs/plans/ 的入口，或入口裡寫了狀態的一節）：從規格的狀態算，不手改。
//     規格已合併 → 已完成；規劃中、等觸發點 → 未開始；其他（討論中、實作中、待審、暫停）→ 進行中。
//     規格已結案時程式看不出是做完、不做了，還是換到下一份規格：要手寫「已完成」或「擱置」，或把下一份規格的連結放最前面；下一份還沒寫，連結移到後面。
//   - 沒有規格的：狀態手寫，不是「未開始」就要在「依據」寫證據或原因。
// 階段的狀態：任務都做完（擱置的不算）而且「過關」寫了日期 → 已結案；有任務或功能開工 → 實作中；其他 → 規劃中。
// 另外擋下：
//   - docs/tasks/、docs/plans/ 有入口沒排進計畫書（依據欄裡任何一個連結連到它，或它的一節，就算）；
//   - 談定的功能（已完成、進行中、未開始）沒有排進階段；
//   - 寫了過關，階段裡還有沒做完的任務或功能。
// 只用 Node 內建的模組，Node 20 以上直接跑。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FEATURE_MAP, governingLink, slug, specStatus, statusKind } from './feature-map-sync.mjs';
import { COUNTED, parseFeatureMap, splitRow } from './feature-map.mjs';
import { PLAN, STAGE_STATUS, TASK_COLUMNS, parsePlan } from './master-plan.mjs';
import { SOURCES, rebaseLinks, replaceSections } from './status-board.mjs';

const cell = (text) => text.replaceAll('|', '\\|');

/** 規格的狀態 → 任務的狀態：{ status }，要人決定時是 { error }。current：表上現在寫的。 */
export function taskStatus(spec, current) {
  const kind = statusKind(spec);
  if (kind === 'merged') return { status: '已完成' };
  if (kind === 'closed') {
    return current === '已完成' || current === '擱置' ? { status: current }
      : { error: '規格已結案：做完或不做了，狀態手寫「已完成」或「擱置」；還有下一份規格，把它的連結放在依據的最前面；下一份還沒寫，把這個連結移到後面（例如「談過了，見…」），狀態就照手寫的' };
  }
  if (current === '擱置') return { error: '寫了「擱置」，規格卻還沒結束：不做了就把規格改成已結案，要繼續做就把狀態改成「未開始」' };
  return { status: spec === '規劃中' || spec === '等觸發點' ? '未開始' : '進行中' };
}

/** 依據欄裡連到的入口（從 repo 根目錄算的路徑），不管在前面還是後面。 */
const entryLinks = (basis) => [...basis.matchAll(/\[[^\]]*\]\([^)]*\)/g)].map(([link]) => governingLink(link, PLAN)?.file).filter(Boolean);

/**
 * 算出兩份檔該有的內容：{ plan, map, problems }；有問題時 plan、map 不能用。
 * read(path) 讀檔，讀不到時是 undefined；entries：docs/tasks/、docs/plans/ 的入口（從 repo 根目錄算的路徑）。
 */
export function sync(planText, mapText, read, entries) {
  const { stages, problems: format } = parsePlan(planText);
  if (format.length) return { problems: format.map((problem) => `計畫書的格式：${problem}`) };
  const problems = [];
  const lines = planText.split('\n');
  const { groups } = parseFeatureMap(mapText);
  const features = groups.flatMap((group) => group.features);
  const linked = new Set();
  for (const stage of stages) {
    for (const task of stage.tasks) {
      for (const file of entryLinks(task.basis)) linked.add(file);
      const link = governingLink(task.basis, PLAN);
      if (!link) {
        if (task.status !== '未開始' && !task.basis) problems.push(`${task.id}「${task.name}」是「${task.status}」：依據要寫證據或原因，有規格就連到規格`);
        continue;
      }
      if (link.file === PLAN) {
        problems.push(`${task.id}「${task.name}」的依據連到計畫書自己：連到規格，或寫證據`);
        continue;
      }
      const spec = specStatus(link, read);
      const { status, error } = spec.error ? spec : taskStatus(spec.status, task.status);
      if (error) {
        problems.push(`${task.id}「${task.name}」：${error}`);
        continue;
      }
      if (status === task.status) continue;
      task.status = status;
      const cells = splitRow(lines[task.line - 1]);
      cells[TASK_COLUMNS.indexOf('狀態')] = status;
      lines[task.line - 1] = `| ${cells.map(cell).join(' | ')} |`;
    }
    const inside = [...stage.tasks, ...features.filter((feature) => feature.milestone === stage.id)];
    const left = inside.filter(({ status }) => status !== '已完成' && status !== '擱置');
    if (stage.passed && left.length) problems.push(`階段 ${stage.number} 寫了過關，還有沒做完的：${left.map(({ id, name }) => (id ? `${id} ${name}` : name)).join('、')}。過關之後才又動工的，在還沒過關的階段加一項新任務連到那份規格，原本的任務依據改寫成完成的證據（日期或 PR）；功能則另列一項排進那個階段`);
    stage.status = stage.passed && !left.length ? '已結案' : inside.some(({ status }) => status === '進行中' || status === '已完成') ? '實作中' : '規劃中';
    lines[stage.statusLine - 1] = `狀態：${stage.status}`;
  }
  for (const entry of entries) {
    if (entry !== PLAN && !linked.has(entry)) problems.push(`${entry} 沒有排進計畫書：在它屬於的任務的「依據」欄連過去，沒有合適的任務就加一項`);
  }
  for (const feature of features) {
    if (COUNTED.has(feature.status) && !feature.milestone) problems.push(`功能地圖第 ${feature.line} 行「${feature.name}」是「${feature.status}」：談定的功能要排進階段（里程碑欄寫 S0、S1…），還沒談定的寫「構想」`);
  }
  const link = posix.relative(posix.dirname(FEATURE_MAP), PLAN);
  let map;
  try {
    map = replaceSections(mapText, {
      里程碑: [`由 \`node tools/plan-sync.mjs\` 從[計畫書](${link})產生，不手改；S0 就是階段 0。`, '',
        '| 編號 | 里程碑 | 完成的樣子 | 狀態 | 入口 |', '|---|---|---|---|---|',
        ...stages.map((stage) => `| ${stage.id} | ${cell(stage.name)} | ${cell(rebaseLinks(stage.gate, posix.dirname(link)))} | ${STAGE_STATUS[stage.status]} | [階段 ${stage.number}](${link}#${slug(stage.heading)}) |`)],
    }, FEATURE_MAP);
  } catch (error) {
    problems.push(error.message);
    return { problems };
  }
  // 里程碑表是新的，這時的格式問題都在功能表裡，例如排進了不存在的階段。
  problems.push(...parseFeatureMap(map).problems.map((problem) => `功能地圖的格式：${problem}`));
  return { plan: lines.join('\n'), map, problems };
}

export function main(args, root = process.cwd()) {
  const unknown = args.find((arg) => arg !== '--check');
  if (unknown) {
    console.error(`不認得的參數：${unknown}`);
    return 2;
  }
  const read = (path) => { try { return readFileSync(join(root, path), 'utf8'); } catch { return undefined; } };
  const before = new Map([PLAN, FEATURE_MAP].map((path) => [path, read(path)]));
  const lost = [...before].filter(([, text]) => text === undefined).map(([path]) => path);
  if (lost.length) {
    console.error(`找不到 ${lost.join('、')}`);
    return 1;
  }
  const entries = SOURCES.flatMap((dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : [])
    .filter((name) => name.endsWith('.md') && name !== 'README.md').sort().map((name) => `${dir}/${name}`));
  const result = sync(before.get(PLAN), before.get(FEATURE_MAP), read, entries);
  if (result.problems.length) {
    console.error(`計畫書有 ${result.problems.length} 個問題：\n${result.problems.join('\n')}`);
    return 1;
  }
  const changed = [[PLAN, result.plan], [FEATURE_MAP, result.map]].filter(([path, text]) => text !== before.get(path));
  if (!changed.length) {
    console.log('計畫書、規格與功能地圖對得上');
    return 0;
  }
  const names = changed.map(([path]) => path).join('、');
  if (args.includes('--check')) {
    console.error(`${names} 和規格的狀態對不上：跑 node tools/plan-sync.mjs，再 git add ${changed.map(([path]) => path).join(' ')}`);
    return 1;
  }
  for (const [path, text] of changed) writeFileSync(join(root, path), text);
  console.log(`已更新 ${names}（記得 git add）`);
  return 0;
}

/** 直接執行時才跑 main：經符號連結或 junction 執行時，兩邊都換成真正的路徑再比（和 tools/leak-scan.mjs 一樣）。 */
function runDirectly() {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (runDirectly()) {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  process.exitCode = main(process.argv.slice(2), root);
}
