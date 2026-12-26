// 計畫書的格式（tools/master-plan.mjs）與同步（tools/plan-sync.mjs）的測試：任務的狀態從規格算、階段從任務算、
// 功能地圖的〈里程碑〉從計畫書產生；規格或談定的功能沒排進計畫時擋下（docs/decisions/D-006.md）。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { check as featureMapCheck } from '../tools/feature-map-sync.mjs';
import { PLAN, parsePlan } from '../tools/master-plan.mjs';
import { main, sync, taskStatus } from '../tools/plan-sync.mjs';

const MAP = 'docs/feature-map.md';
const TABLE = '| 編號 | 任務 | 誰做 | 怎樣算完成 | 狀態 | 依據 |\n|---|---|---|---|---|---|';
const stage = (number, rows, { status = '規劃中', gate = '看得出來', passed = '—', name = `第 ${number} 段` } = {}) => `## 階段 ${number} ${name}\n\n狀態：${status}\n\n說明不讀。\n\n- 過關條件：${gate}\n- 過關：${passed}\n\n${TABLE}\n${rows.join('\n')}\n`;
const planOf = (...stages) => `# 計畫\n\n狀態：實作中｜下一步：往下做｜等誰：—\n\n## 怎麼改\n\n\`\`\`text\n## 階段 9 例子不讀\n\`\`\`\n\n${stages.join('\n')}\n## 階段以外的標題不讀\n`;
const row = (id, status = '未開始', basis = '—') => `| ${id} | 任務 ${id} | AI | 做完看得到 | ${status} | ${basis} |`;
const mapOf = (...features) => `# 專案\n\n## 里程碑\n\n舊的內容會整節換掉\n\n## 群組\n\n| 功能 | 狀態 | 里程碑 | 進度 | 說明 |\n|---|---|---|---|---|\n${(features.length ? features : ['| 點子 | 構想 | — | — | — |']).join('\n')}\n`;
const SPECS = {
  'docs/tasks/a.md': '# 甲\n\n狀態：實作中｜下一步：做｜等誰：AI\n\n## 第 1 段\n\n狀態：已合併\n\n## 第 2 段\n\n狀態：規劃中\n',
  'docs/tasks/done.md': '# 乙\n\n狀態：已合併｜完成：好了｜等誰：—\n',
  'docs/tasks/closed.md': '# 丙\n\n狀態：已結案｜完成：不做了｜等誰：—\n',
  'docs/plans/talk.md': '# 丁\n\n狀態：討論中｜下一步：談｜等誰：使用者\n',
};
const read = (path) => SPECS[path];
const run = (plan, map = mapOf(), entries = []) => sync(plan, map, read, entries);
const statuses = (plan) => parsePlan(plan).stages.map((one) => [one.status, ...one.tasks.map((task) => task.status)]);

describe('計畫書的格式', () => {
  test('讀出階段與任務；程式碼區塊與別的標題不讀；`\\|` 是格子裡的直線', () => {
    const { stages, problems } = parsePlan(planOf(stage(0, [row('0-1', '已完成', '看過 a \\| b'), row('0-2')], { status: '實作中' }), stage(1, [row('1-1')])));
    assert.deepEqual(problems, []);
    assert.deepEqual(stages.map(({ id, number, name, heading, gate, passed }) => [id, number, name, heading, gate, passed]), [['S0', 0, '第 0 段', '階段 0 第 0 段', '看得出來', ''], ['S1', 1, '第 1 段', '階段 1 第 1 段', '看得出來', '']]);
    assert.deepEqual(stages[0].tasks.map(({ id, name, who, goal, status, basis }) => [id, name, who, goal, status, basis]), [['0-1', '任務 0-1', 'AI', '做完看得到', '已完成', '看過 a | b'], ['0-2', '任務 0-2', 'AI', '做完看得到', '未開始', '']]);
  });

  test('寫錯的都說得出是哪一種', () => {
    const good = stage(0, [row('0-1')]);
    for (const [plan, message] of [
      ['# 計畫\n', /沒有任何階段/],
      [planOf(stage(1, [row('1-1')])), /應該是階段 0/],
      [planOf(good, stage(2, [row('2-1')])), /應該是階段 1/],
      [planOf(good.replace('## 階段 0 第 0 段', '## 階段 零')), /階段的標題要寫成/],
      [planOf(good.replace('狀態：規劃中', '狀態：做一半')), /第一個非空行要是「狀態：<值>」/],
      [planOf(good.replace('狀態：規劃中\n\n', '')), /第一個非空行要是「狀態：<值>」/],
      [planOf(good.replace('- 過關條件：看得出來\n', '')), /少了「- 過關條件：…」/],
      [planOf(good.replace('- 過關：—\n', '')), /少了「- 過關：…」/],
      [planOf(good.replace('- 過關：—', '- 過關：')), /「過關」不能空/],
      [planOf(stage(0, [row('0-1', '已完成', '好了')], { passed: '好了' })), /日期加上誰同意/],
      [planOf(good.replace(TABLE, '| 編號 | 任務 |\n|---|---|')), /任務表的表頭要是/],
      [planOf(good.replace('|---|---|---|---|---|---|\n', '')), /下一行要是分隔線/],
      [planOf(good.split('\n| 編號')[0]), /少了任務表/],
      [planOf(stage(0, ['| 0-1 | 甲 | AI |'])), /要 6 欄，這一列是 3 欄/],
      [planOf(stage(0, [row('0-1'), row('0-3')])), /編號要是 0-2，現在是「0-3」/],
      [planOf(stage(0, [row('0-1'), row('0-1')])), /編號要是 0-2/],
      [planOf(stage(0, ['| 0-1 | 甲 |  | 好 | 未開始 | — |'])), /都不能空/],
      [planOf(stage(0, [row('0-1', '快好了')])), /狀態「快好了」不認得/],
      [planOf(`${good}\n中間\n\n${TABLE}\n${row('0-2')}`), /只能有一張任務表/],
    ]) assert.match(parsePlan(plan).problems.join('\n'), message);
  });
});

describe('從規格算狀態', () => {
  test('規格的每一種狀態算成哪一種；看不出是做完還是不做的，要人決定', () => {
    const ongoing = [['規劃中', '未開始'], ['等觸發點', '未開始'], ['討論中', '進行中'], ['實作中', '進行中'], ['待審', '進行中'], ['暫停（等硬體）', '進行中']];
    for (const current of ['未開始', '進行中', '已完成']) for (const [spec, want] of ongoing) assert.deepEqual(taskStatus(spec, current), { status: want }, `${spec} ${current}`);
    // 表上寫擱置、規格還在動：不能靜靜改回來，也不能當成擱置。
    for (const [spec] of ongoing) assert.match(taskStatus(spec, '擱置').error, /規格卻還沒結束/, spec);
    for (const current of ['未開始', '進行中', '已完成', '擱置']) assert.deepEqual(taskStatus('已合併', current), { status: '已完成' });
    for (const spec of ['已結案', '已結案 → D-009']) {
      for (const current of ['已完成', '擱置']) assert.deepEqual(taskStatus(spec, current), { status: current });
      for (const current of ['未開始', '進行中']) assert.match(taskStatus(spec, current).error, /規格已結案：做完或不做了，狀態手寫/, `${spec} ${current}`);
    }
  });

  test('先談過、再寫規格：狀態看最前面那一份，兩份都算排進計畫；談完、規格還沒寫時擋下，不當成做完', () => {
    const both = run(planOf(stage(0, [row('0-1', '未開始', '[甲](../tasks/a.md)；談過的見 [丙](../tasks/closed.md)')])), mapOf(), ['docs/tasks/a.md', 'docs/tasks/closed.md']);
    assert.deepEqual([both.problems, statuses(both.plan)], [[], [['實作中', '進行中']]]);
    assert.match(run(planOf(stage(0, [row('0-1', '進行中', '[丙](../tasks/closed.md)')]))).problems.join(), /0-1「任務 0-1」：規格已結案/);
  });

  test('連到整份、連到一節、手寫的；改了狀態的列其他字不動；第二次執行不改任何字', () => {
    const plan = planOf(stage(0, [
      row('0-1', '未開始', '[甲](../tasks/a.md) 還有 a \\| b'), row('0-2', '未開始', '[甲的第 1 段](../tasks/a.md#第-1-段)'), row('0-3', '已完成', '[甲的第 2 段](../tasks/a.md#第-2-段)'),
      row('0-4', '未開始', '[丁](talk.md)'), row('0-5', '進行中', '使用者 2030-01-01 開始看'), row('0-6', '擱置', '[丙](../tasks/closed.md)'), row('0-7'),
    ]));
    const first = run(plan, mapOf(), Object.keys(SPECS).filter((path) => !path.includes('done')));
    assert.deepEqual(first.problems, []);
    assert.deepEqual(statuses(first.plan), [['實作中', '進行中', '已完成', '未開始', '進行中', '進行中', '擱置', '未開始']]);
    assert.ok(first.plan.includes(row('0-1', '進行中', '[甲](../tasks/a.md) 還有 a \\| b')));
    const second = run(first.plan, first.map);
    assert.deepEqual([second.problems, second.plan, second.map], [[], first.plan, first.map]);
  });

  test('階段：沒開工是規劃中；都做完但沒過關是實作中；過關才已結案；有功能開工也算開工', () => {
    const done = [row('0-1', '已完成', '試過'), row('0-2', '擱置', '不做了')];
    assert.equal(statuses(run(planOf(stage(0, [row('0-1')]))).plan)[0][0], '規劃中');
    assert.equal(statuses(run(planOf(stage(0, done))).plan)[0][0], '實作中');
    assert.equal(statuses(run(planOf(stage(0, done, { passed: '2030-01-02 使用者同意' }))).plan)[0][0], '已結案');
    assert.equal(statuses(run(planOf(stage(0, [row('0-1')])), mapOf('| 甲 | 進行中 | S0 | — | [甲](tasks/a.md) |')).plan)[0][0], '實作中');
  });

  test('功能地圖的〈里程碑〉整節從計畫書產生：連結換成從 docs/ 出發，其他節不動，feature-map-sync 讀得過', () => {
    const plan = planOf(stage(0, [row('0-1', '已完成', '試過')], { gate: '照 [丁](talk.md) 做到 a | b' }), stage(1, [row('1-1')], { name: '看診、批價' }));
    const map = mapOf('| 甲 | 未開始 | S1 | — | 保留 |');
    const result = run(plan, map);
    assert.deepEqual(result.problems, []);
    assert.ok(result.map.includes('| S0 | 第 0 段 | 照 [丁](plans/talk.md) 做到 a \\| b | 進行中 | [階段 0](plans/master-plan.md#階段-0-第-0-段) |\n| S1 | 看診、批價 | 看得出來 | 未開始 | [階段 1](plans/master-plan.md#階段-1-看診批價) |\n'));
    assert.ok(!result.map.includes('舊的內容會整節換掉'));
    assert.equal(result.map.split('## 群組')[1], map.split('## 群組')[1]);
    // 別節本來就有的空行也不動。
    const loose = map.replace('## 群組\n', '## 群組\n\n\n文字\n\n\n');
    assert.equal(run(plan, loose).map.split('## 群組')[1], loose.split('## 群組')[1]);
    assert.deepEqual(featureMapCheck(result.map, (path) => (path === PLAN ? result.plan : read(path))), []);
  });
});

describe('對不上就擋', () => {
  const problems = (...args) => run(...args).problems.join('\n');

  test('規格沒排進計畫書；連到其中一節就算排進去；計畫書自己不用', () => {
    const plan = planOf(stage(0, [row('0-1', '未開始', '[第 1 段](../tasks/a.md#第-1-段)'), row('0-2', '未開始', '參考 [丁](talk.md)')]));
    const result = run(plan, mapOf(), ['docs/tasks/a.md', 'docs/plans/talk.md', PLAN]);
    assert.deepEqual([result.problems, statuses(result.plan)[0].at(-1)], [[], '未開始'], '不在開頭的連結算排進計畫，狀態照手寫的');
    assert.match(problems(plan, mapOf(), ['docs/tasks/done.md']), /docs\/tasks\/done\.md 沒有排進計畫書/);
  });

  test('連到的規格或那一節不在、連到計畫書自己', () => {
    assert.match(problems(planOf(stage(0, [row('0-1', '未開始', '[x](../tasks/none.md)')]))), /0-1「任務 0-1」：連到的 docs\/tasks\/none\.md 不存在/);
    assert.match(problems(planOf(stage(0, [row('0-1', '未開始', '[x](../tasks/a.md#沒有)')]))), /找不到 #沒有 這一節/);
    assert.match(problems(planOf(stage(0, [row('0-1', '未開始', '[x](master-plan.md#階段-0-第-0-段)')]))), /連到計畫書自己/);
  });

  test('沒有規格又不是「未開始」：要寫證據或原因', () => {
    for (const status of ['已完成', '進行中', '擱置']) assert.match(problems(planOf(stage(0, [row('0-1', status)]))), new RegExp(`是「${status}」：依據要寫證據或原因`));
  });

  test('寫了過關，還有沒做完的任務或功能', () => {
    const done = { passed: '2030-01-02 使用者同意' };
    assert.match(problems(planOf(stage(0, [row('0-1', '已完成', '試過'), row('0-2')], done))), /階段 0 寫了過關，還有沒做完的：0-2 任務 0-2/);
    assert.match(problems(planOf(stage(0, [row('0-1', '已完成', '試過')], done)), mapOf('| 甲 | 未開始 | S0 | — | — |')), /還有沒做完的：甲/);
    // 規格退回去時也擋：表上寫已完成，算出來是進行中。
    assert.match(problems(planOf(stage(0, [row('0-1', '已完成', '[甲](../tasks/a.md)')], done))), /還有沒做完的：0-1 任務 0-1。過關之後才又動工的，在還沒過關的階段加一項新任務/);
    // 照訊息說的做就過得了。
    assert.equal(problems(planOf(stage(0, [row('0-1', '已完成', '2030-01-01 做完，見 [甲](../tasks/a.md)')], done), stage(1, [row('1-1', '進行中', '[甲](../tasks/a.md)')])), mapOf(), ['docs/tasks/a.md']), '');
  });

  test('談定的功能沒排進階段、排進不存在的階段、功能地圖少了〈里程碑〉', () => {
    const plan = planOf(stage(0, [row('0-1')]));
    for (const status of ['未開始', '進行中', '已完成']) assert.match(problems(plan, mapOf(`| 甲 | ${status} | — | — | — |`)), /「甲」是「.+」：談定的功能要排進階段/);
    assert.equal(problems(plan, mapOf('| 甲 | 構想 | — | — | — |', '| 乙 | 擱置 | — | — | — |')), '');
    assert.match(problems(plan, mapOf('| 甲 | 未開始 | S7 | — | — |')), /里程碑「S7」不在/);
    assert.match(problems(plan, mapOf().replace('## 里程碑', '## 別的')), /docs\/feature-map\.md 少了 〈里程碑〉/);
  });
});

describe('指令', () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-sync-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const quiet = (args) => {
    const lines = [];
    const original = [console.log, console.error];
    console.log = console.error = (text) => lines.push(text);
    try { return [main(args, root), lines.join('\n')]; } finally { [console.log, console.error] = original; }
  };

  test('--check 只比對、說要跑什麼；沒有 --check 才寫檔；規格改了又對不上；壞掉時不寫檔', () => {
    assert.match(quiet(['--check'])[1], /找不到 docs\/plans\/master-plan\.md、docs\/feature-map\.md/);
    for (const dir of ['docs/tasks', 'docs/plans']) mkdirSync(join(root, dir), { recursive: true });
    const put = (path, text) => writeFileSync(join(root, path), text);
    const get = (path) => readFileSync(join(root, path), 'utf8');
    const plan = planOf(stage(0, [row('0-1', '未開始', '[甲](../tasks/a.md)')]));
    put(PLAN, plan);
    put(MAP, mapOf());
    put('docs/tasks/a.md', SPECS['docs/tasks/a.md']);
    put('docs/tasks/README.md', '# 說明\n');
    const [code, text] = quiet(['--check']);
    assert.equal(code, 1);
    assert.match(text, /跑 node tools\/plan-sync\.mjs，再 git add docs\/plans\/master-plan\.md docs\/feature-map\.md/);
    assert.equal(get(PLAN), plan, '--check 不寫檔');
    assert.equal(quiet([])[0], 0);
    assert.deepEqual(quiet(['--check']), [0, '計畫書、規格與功能地圖對得上']);
    assert.deepEqual(statuses(get(PLAN)), [['實作中', '進行中']]);
    put('docs/tasks/a.md', SPECS['docs/tasks/done.md']);
    assert.equal(quiet(['--check'])[0], 1);
    put('docs/tasks/b.md', SPECS['docs/tasks/done.md']);
    const before = get(PLAN);
    assert.match(quiet([])[1], /docs\/tasks\/b\.md 沒有排進計畫書/);
    assert.equal(get(PLAN), before, '有問題時不寫檔');
    assert.equal(quiet(['--wat'])[0], 2);
  });
});
