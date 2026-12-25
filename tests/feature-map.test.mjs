// 讀功能地圖（tools/feature-map.mjs）的測試。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseFeatureMap } from '../tools/feature-map.mjs';

const SAMPLE = `# 範例專案

說明文字不讀。

## 里程碑

| 編號 | 里程碑 | 完成的樣子 | 狀態 | 入口 |
|---|---|---|---|---|
| M1 | 第一步 | 做到了就看得出來 | 進行中 | [規格](tasks/a.md) |
| M2 | 第二步 | 也看得出來 | 未開始 | — |

## 甲群組

甲群組的說明，
接到第二行。

| 功能 | 狀態 | 里程碑 | 進度 | 說明 |
|---|---|---|---|---|
| 做完的 | 已完成 | M1 | — | |
| 做一半的 | 進行中 | M1 | 1/4 | 有 \\| 直線 |
| 沒寫步數的 | 進行中 | M1 | — | — |
| 還沒做的 | 未開始 | M2 | 0/3 | |

### 三級標題不讀

## 乙群組

| 功能 | 狀態 | 里程碑 | 進度 | 說明 |
|---|---|---|---|---|
| 點子 | 構想 | — | — | |
| 先不做 | 擱置 | — | — | |
`;

const withRows = (rows) => `# 專案\n\n## 里程碑\n\n| 編號 | 里程碑 | 完成的樣子 | 狀態 | 入口 |\n|---|---|---|---|---|\n| M1 | 一 | 結果 | 進行中 | — |\n\n## 群組\n\n| 功能 | 狀態 | 里程碑 | 進度 | 說明 |\n|---|---|---|---|---|\n${rows.join('\n')}\n`;

test('讀得出標題、里程碑、群組、說明與每一列', () => {
  const map = parseFeatureMap(SAMPLE);
  assert.deepEqual(map.problems, []);
  assert.equal(map.title, '範例專案');
  assert.deepEqual(map.milestones.map((m) => [m.id, m.status, m.link]), [['M1', '進行中', '[規格](tasks/a.md)'], ['M2', '未開始', '']]);
  assert.deepEqual(map.groups.map((g) => g.name), ['甲群組', '乙群組']);
  assert.equal(map.groups[0].description, '甲群組的說明， 接到第二行。');
  const [done, half, noSteps, todo] = map.groups[0].features;
  assert.equal(done.milestone, 'M1');
  assert.deepEqual(half.progress, { done: 1, total: 4 });
  assert.equal(half.note, '有 | 直線');
  assert.equal(noSteps.note, '');
  assert.deepEqual(todo.progress, { done: 0, total: 3 });
});

test('格式不對的都報出來，帶行號', () => {
  const cases = [
    [['| 甲 | 做完了 | — | — | |'], /狀態「做完了」不認得/],
    [['| 甲 | 進行中 | M9 | — | |'], /里程碑「M9」不在/],
    [['| 甲 | 構想 | M1 | — | |'], /不排進里程碑/],
    [['| 甲 | 進行中 | — | 5/3 | |'], /完成的不能比全部多/],
    [['| 甲 | 進行中 | — | 一半 | |'], /要寫成「完成的步數\/全部的步數」/],
    [['| 甲 | 已完成 | — | 2/3 | |'], /已完成的進度要是 3\/3/],
    [['| 甲 | 未開始 | — | 1/3 | |'], /未開始的進度要是 0\/3/],
    [['| 甲 | 擱置 | — | 0/3 | |'], /不寫進度/],
    [['| 甲 | 進行中 | — | 0/0 | |'], /全部至少 1 步/],
    [['| 甲 | 進行中 | — | 1234567/9999999 | |'], /各最多 6 位數/],
    [['| 甲 | 進行中 |  | — | |'], /里程碑欄不能空/],
    [['| 甲 | 進行中 | — | — |'], /要 5 欄/],
    [['| 甲 | 進行中 | — | — | |', '| 甲 | 未開始 | — | — | |'], /重複/],
    [['|  | 進行中 | — | — | |'], /名稱不能空/],
  ];
  for (const [rows, pattern] of cases) {
    const { problems } = parseFeatureMap(withRows(rows));
    assert.ok(problems.some((p) => pattern.test(p)), `${rows.join(' / ')} → ${problems.join('；')}`);
    assert.ok(problems.every((p) => /^第 \d+ 行：/.test(p)), problems.join('；'));
  }
});

test('結構不對的也報', () => {
  const problems = (text) => parseFeatureMap(text).problems.join('\n');
  const ok = withRows(['| 甲 | 未開始 | — | — | |']);
  assert.equal(problems(ok), '');
  const cases = [
    ['# 甲\n\n## 群組\n\n| 名稱 | 狀態 |\n|---|---|\n', /表頭要是/],
    ['# 甲\n\n## 群組\n\n| 功能 | 狀態 | 里程碑 | 進度 | 說明 |\n|---|---|---|---|---|\n| 甲 | 未開始 | — | — | |\n', /少了〈里程碑〉/],
    [`${ok}\n## 空的\n\n只有文字\n`, /第 \d+ 行：群組〈空的〉沒有功能表/],
    [withRows(['| 甲 | 進行中 | M1 | — | |']).replace('| 結果 | 進行中 |', '| 結果 | 已完成 |'), /標了已完成，裡面還有沒完成的功能/],
    [withRows(['| 甲 | 進行中 | M1 | — | |']).replace('| 結果 | 進行中 |', '| 結果 | 未開始 |'), /標了未開始，裡面已經有開工或完成的功能/],
    ['沒有標題\n', /少了一級標題/],
    [ok.replace('| M1 | 一 |', '| 1M | 一 |'), /要以英文字母開頭/],
    [`${ok}\n# 第二個\n`, /只能有一個一級標題/],
    [`${ok}\n## 里程碑\n`, /〈里程碑〉只能有一節/],
    [`${ok}\n## 群組\n\n| 功能 | 狀態 | 里程碑 | 進度 | 說明 |\n|---|---|---|---|---|\n| 乙 | 未開始 | — | — | |\n`, /群組〈群組〉重複/],
    [ok.replace('|---|---|---|---|---|\n| 甲', '| 甲'), /表頭下一行要是分隔線/],
    [ok.replace('| M1 | 一 | 結果 | 進行中 | — |', '| M1 | 一 | 結果 | 進行中 |'), /里程碑的表要 5 欄/],
    [ok.replace('| M1 | 一 | 結果 | 進行中 | — |', '| M1 | 一 | 結果 | 進行中 | — |\n| M1 | 二 | 結果 | 未開始 | — |'), /編號「M1」重複/],
    [ok.replace('| M1 | 一 | 結果 |', '| M1 |  | 結果 |'), /里程碑的名稱不能空/],
    [ok.replace('| M1 | 一 | 結果 |', '| M1 | 一 |  |'), /「完成的樣子」不能空/],
    [ok.replace('| 結果 | 進行中 |', '| 結果 | 做完了 |'), /里程碑的狀態「做完了」不認得/],
    [`${ok}\n| 功能 | 狀態 | 里程碑 | 進度 | 說明 |\n|---|---|---|---|---|\n| 乙 | 未開始 | — | — | |\n`, /只能有一張表/],
    [`| 功能 | 狀態 | 里程碑 | 進度 | 說明 |\n|---|---|---|---|---|\n| 乙 | 未開始 | — | — | |\n\n${ok}`, /表格要放在〈里程碑〉或某個群組的二級標題底下/],
    ['# 專案\n\n## 里程碑\n\n| 編號 | 里程碑 | 完成的樣子 | 狀態 | 入口 |\n|---|---|---|---|---|\n| M1 | 一 | 結果 | 進行中 | — |\n', /至少要有一個群組/],
    [`## 群組\n\n${ok}`, /二級標題要寫在它後面/],
    [`${ok}\n## 空表\n\n| 功能 | 狀態 | 里程碑 | 進度 | 說明 |\n|---|---|---|---|---|\n`, /〈空表〉的表沒有任何功能/],
  ];
  for (const [text, pattern] of cases) assert.match(problems(text), pattern, text);
});

test('這個 repo 的功能地圖沒有格式問題', () => {
  assert.deepEqual(parseFeatureMap(readFileSync(new URL('../docs/feature-map.md', import.meta.url), 'utf8')).problems, []);
});
