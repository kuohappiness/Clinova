// 讀計畫書（docs/plans/master-plan.md）：每個階段的狀態、過關條件與任務表，讀成資料並檢查格式。
// 寫法見計畫書的〈怎麼改這份計畫〉。算狀態與比對在 tools/plan-sync.mjs；tools/handoff.mjs（PR 的計畫編號）與
// tools/project-dashboard/build.mjs（階段進度）也用這裡。只用 Node 內建的功能，Node 20 以上。
import { isDivider, isRow, splitRow } from './feature-map.mjs';

export const PLAN = 'docs/plans/master-plan.md';
export const TASK_STATUSES = ['已完成', '進行中', '未開始', '擱置'];
/** 階段的狀態行用入口的狀態值（技術債的 `段` 標籤與 feature-map-sync 才讀得懂）→ 功能地圖〈里程碑〉的狀態。 */
export const STAGE_STATUS = { 規劃中: '未開始', 實作中: '進行中', 已結案: '已完成' };
export const TASK_COLUMNS = ['編號', '任務', '誰做', '怎樣算完成', '狀態', '依據'];
/** 任務的編號：<階段>-<第幾項>。 */
export const TASK_ID = /^\d{1,2}-\d{1,3}$/;
const NONE = '—';

/**
 * 讀計畫書：{ stages: [{ number, id（功能地圖用的編號，S0）, name, heading, status, statusLine, gate, passed, tasks, line }], problems }。
 * 任務：{ id, name, who, goal, status, basis（依據，「—」是空字串）, line }。行號從 1 起。
 * 「## 階段 <數字> <名稱>」開始一個階段；其他二級標題底下的不讀，程式碼區塊裡的也不讀。
 */
export function parsePlan(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const stages = [];
  const problems = [];
  const at = (i, message) => problems.push(`第 ${i + 1} 行：${message}`);
  let stage = null;
  let table = null;
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = /^#{1,2} +(.+?)\s*#*\s*$/.exec(line)?.[1];
    if (heading !== undefined) {
      stage = null;
      table = null;
      if (!/^階段(?:\s|\d)/.test(heading)) continue;
      const match = /^階段 (\d{1,2}) (\S.*)$/.exec(heading);
      if (!match) {
        at(i, `階段的標題要寫成「## 階段 <數字> <名稱>」，現在是「${heading}」`);
        continue;
      }
      const number = Number(match[1]);
      if (number !== stages.length) at(i, `階段要從 0 照順序編，這裡應該是階段 ${stages.length}`);
      stage = { number, id: `S${number}`, name: match[2], heading, status: '', statusLine: 0, gate: '', passed: null, tasks: [], line: i + 1 };
      stages.push(stage);
      continue;
    }
    if (!stage) continue;
    if (!isRow(line)) {
      table = null;
      if (!line.trim()) continue;
      if (!stage.statusLine) {
        stage.statusLine = i + 1;
        stage.status = /^狀態：(.*)$/.exec(line)?.[1].trim() ?? '';
        if (!Object.hasOwn(STAGE_STATUS, stage.status)) at(i, `階段 ${stage.number} 的標題下第一個非空行要是「狀態：<值>」，值是 ${Object.keys(STAGE_STATUS).join('、')}`);
        continue;
      }
      const field = /^- (過關條件|過關)：\s*(.*?)\s*$/.exec(line);
      if (field?.[1] === '過關條件') stage.gate = field[2];
      else if (field) {
        stage.passed = field[2] === NONE ? '' : field[2];
        if (stage.passed && !/^\d{4}-\d{2}-\d{2} \S/.test(stage.passed)) at(i, `階段 ${stage.number} 的「過關」要寫「${NONE}」，或日期加上誰同意（例如 2030-01-02 使用者同意）`);
        if (!field[2]) at(i, `階段 ${stage.number} 的「過關」不能空：還沒過關寫「${NONE}」`);
      }
      continue;
    }
    const cells = splitRow(line);
    if (!table) {
      if (stage.tasks.length) at(i, `階段 ${stage.number} 只能有一張任務表`);
      const ok = cells.join('|') === TASK_COLUMNS.join('|');
      if (!ok) at(i, `任務表的表頭要是「${TASK_COLUMNS.join(' | ')}」`);
      table = { header: ok, skip: !ok };
      continue;
    }
    if (table.skip) continue;
    if (table.header) {
      table = {};
      if (isDivider(cells)) continue;
      at(i, '表頭下一行要是分隔線（|---|---|…）');
    }
    if (cells.length !== TASK_COLUMNS.length) {
      at(i, `任務表要 ${TASK_COLUMNS.length} 欄，這一列是 ${cells.length} 欄`);
      continue;
    }
    const [id, name, who, goal, status, basis] = cells;
    const want = `${stage.number}-${stage.tasks.length + 1}`;
    if (id !== want) at(i, `編號要是 ${want}，現在是「${id}」：照順序編，不跳號、不重用；不做的任務留著，狀態寫「擱置」`);
    if (!name || !who || !goal) at(i, `「任務」「誰做」「怎樣算完成」都不能空`);
    if (!TASK_STATUSES.includes(status)) at(i, `狀態「${status}」不認得：用 ${TASK_STATUSES.join('、')}`);
    stage.tasks.push({ id, name, who, goal, status, basis: basis === NONE ? '' : basis, line: i + 1 });
  }
  if (!stages.length) problems.push('沒有任何階段（## 階段 0 <名稱>）');
  for (const { number, statusLine, gate, passed, tasks, line } of stages) {
    const missing = [!statusLine && '狀態行', !gate && '「- 過關條件：…」', passed === null && '「- 過關：…」', !tasks.length && '任務表'].filter(Boolean);
    if (missing.length) problems.push(`第 ${line} 行：階段 ${number} 少了${missing.join('、')}`);
  }
  return { stages, problems };
}
