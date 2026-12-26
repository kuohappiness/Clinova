// 讀功能地圖（docs/feature-map.md）：一份 Markdown 裡的里程碑表與各群組的功能表，讀成資料並檢查格式。
// tools/feature-map-sync.mjs、tools/plan-sync.mjs 與 tools/project-dashboard/build.mjs 用它；只用 Node 內建的功能，Node 20 以上。
// 〈里程碑〉的表由 tools/plan-sync.mjs 從計畫書（docs/plans/master-plan.md）產生，這裡只讀。

export const STATUSES = ['已完成', '進行中', '未開始', '構想', '擱置'];
export const MILESTONE_STATUSES = ['已完成', '進行中', '未開始'];
/** 算進度的狀態：構想（還沒談定）與擱置不算。 */
export const COUNTED = new Set(['已完成', '進行中', '未開始']);
const MILESTONE_HEADING = '里程碑';
const MILESTONE_COLUMNS = ['編號', '里程碑', '完成的樣子', '狀態', '入口'];
const FEATURE_COLUMNS = ['功能', '狀態', '里程碑', '進度', '說明'];
const NONE = '—';

/** 一列表格拆成儲存格；`\|` 是儲存格裡的直線。tools/master-plan.mjs 也用。 */
export function splitRow(line) {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let current = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && body[i + 1] === '|') {
      current += '|';
      i++;
    } else if (body[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else current += body[i];
  }
  cells.push(current.trim());
  return cells;
}

export const isRow = (line) => line.trim().startsWith('|');
export const isDivider = (cells) => cells.every((cell) => /^:?-+:?$/.test(cell));

/**
 * 讀功能地圖：{ title, milestones, groups, problems }。
 * 一級標題是專案名稱；〈里程碑〉一節一張表；其他每個二級標題是一個群組，底下一張功能表，表前的第一段文字是群組的說明。
 * 三級以下的標題與表外的文字不讀。problems 是格式問題（行號從 1 起）。
 */
export function parseFeatureMap(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const problems = [];
  let title;
  const milestones = [];
  const groups = [];
  let section = null;
  let table = null;
  const at = (i, message) => problems.push(`第 ${i + 1} 行：${message}`);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h1 = /^# +(.+?)\s*#*\s*$/.exec(line);
    const h2 = /^## +(.+?)\s*#*\s*$/.exec(line);
    if (h1) {
      if (title !== undefined) at(i, '只能有一個一級標題');
      title ??= h1[1];
      section = null;
      continue;
    }
    if (h2) {
      table = null;
      if (title === undefined) at(i, '第一個標題要是一級標題（# 專案名稱），二級標題要寫在它後面');
      if (h2[1] === MILESTONE_HEADING) {
        if (section?.kind === 'milestones' || milestones.length) at(i, `〈${MILESTONE_HEADING}〉只能有一節`);
        section = { kind: 'milestones', line: i, hasTable: false };
      } else {
        if (groups.some((group) => group.name === h2[1])) at(i, `群組〈${h2[1]}〉重複`);
        section = { kind: 'group', line: i, hasTable: false, group: { name: h2[1], description: '', features: [], line: i + 1, hasTable: false } };
        groups.push(section.group);
      }
      continue;
    }
    if (/^#{3,} /.test(line)) {
      table = null;
      continue;
    }
    if (!section) {
      if (isRow(line)) at(i, '表格要放在〈里程碑〉或某個群組的二級標題底下');
      continue;
    }
    if (!isRow(line)) {
      if (table) table = null;
      if (section.kind === 'group' && !section.hasTable && !section.group.description && line.trim()) {
        // 表前的第一段文字（可以跨好幾行）。
        const paragraph = [];
        while (i < lines.length && lines[i].trim() && !isRow(lines[i]) && !/^#{1,6} /.test(lines[i])) paragraph.push(lines[i++].trim());
        section.group.description = paragraph.join(' ');
        i--;
      }
      continue;
    }
    const cells = splitRow(line);
    if (!table) {
      if (section.hasTable) {
        at(i, `〈${section.kind === 'milestones' ? MILESTONE_HEADING : section.group.name}〉只能有一張表`);
        table = { skip: true };
        continue;
      }
      section.hasTable = true;
      if (section.group) section.group.hasTable = true;
      const expected = section.kind === 'milestones' ? MILESTONE_COLUMNS : FEATURE_COLUMNS;
      if (cells.join('|') !== expected.join('|')) {
        at(i, `表頭要是「${expected.join(' | ')}」，現在是「${cells.join(' | ')}」`);
        table = { skip: true };
        continue;
      }
      table = { header: true };
      continue;
    }
    if (table.skip) continue;
    if (table.header) {
      table = {};
      if (isDivider(cells)) continue;
      at(i, '表頭下一行要是分隔線（|---|---|…）');
    }
    if (section.kind === 'milestones') {
      if (cells.length !== MILESTONE_COLUMNS.length) {
        at(i, `里程碑的表要 ${MILESTONE_COLUMNS.length} 欄，這一列是 ${cells.length} 欄`);
        continue;
      }
      const [id, name, goal, status, link] = cells;
      if (!/^[A-Za-z][\w-]*$/.test(id)) at(i, `里程碑的編號「${id}」要以英文字母開頭，只用英數字、底線與連字號`);
      else if (milestones.some((milestone) => milestone.id === id)) at(i, `里程碑的編號「${id}」重複`);
      if (!name) at(i, '里程碑的名稱不能空');
      if (!goal) at(i, '「完成的樣子」不能空：用一句做到了就能判斷的話寫');
      if (!MILESTONE_STATUSES.includes(status)) at(i, `里程碑的狀態「${status}」不認得：用 ${MILESTONE_STATUSES.join('、')}`);
      milestones.push({ id, name, goal, status, link: link === NONE ? '' : link, line: i + 1 });
      continue;
    }
    if (cells.length !== FEATURE_COLUMNS.length) {
      at(i, `功能的表要 ${FEATURE_COLUMNS.length} 欄，這一列是 ${cells.length} 欄`);
      continue;
    }
    const [name, status, milestone, progressText, note] = cells;
    const feature = { name, status, milestone: milestone === NONE ? '' : milestone, progress: null, note: note === NONE ? '' : note, line: i + 1 };
    if (!name) at(i, '功能的名稱不能空');
    else if (section.group.features.some((other) => other.name === name)) at(i, `〈${section.group.name}〉裡的功能「${name}」重複`);
    if (!milestone) at(i, `里程碑欄不能空：還沒排進里程碑的寫「${NONE}」`);
    if (!STATUSES.includes(status)) at(i, `狀態「${status}」不認得：用 ${STATUSES.join('、')}`);
    if (progressText !== NONE) {
      const match = /^(\d{1,6})\/(\d{1,6})$/.exec(progressText);
      if (!match) at(i, `進度「${progressText}」要寫成「完成的步數/全部的步數」（例如 3/9，各最多 6 位數），沒有步驟寫「${NONE}」`);
      else {
        const [done, total] = [Number(match[1]), Number(match[2])];
        if (total < 1 || done > total) at(i, `進度「${progressText}」不對：全部至少 1 步，完成的不能比全部多`);
        else if (status === '已完成' && done !== total) at(i, `已完成的進度要是 ${total}/${total}`);
        else if (status === '未開始' && done !== 0) at(i, `未開始的進度要是 0/${total}`);
        else if (status !== '已完成' && status !== '未開始' && status !== '進行中') at(i, `「${status}」的功能不寫進度，寫「${NONE}」`);
        else feature.progress = { done, total };
      }
    }
    section.group.features.push(feature);
  }

  if (title === undefined) problems.push('少了一級標題（# 專案名稱）');
  if (!milestones.length) problems.push(`少了〈${MILESTONE_HEADING}〉一節或它的表`);
  if (!groups.length) problems.push('至少要有一個群組（〈里程碑〉以外的二級標題，底下一張功能表）');
  for (const group of groups) {
    if (!group.hasTable) problems.push(`第 ${group.line} 行：群組〈${group.name}〉沒有功能表`);
    else if (!group.features.length) problems.push(`第 ${group.line} 行：群組〈${group.name}〉的表沒有任何功能`);
  }
  const ids = new Set(milestones.map((milestone) => milestone.id));
  for (const group of groups) {
    for (const feature of group.features) {
      if (feature.milestone && !ids.has(feature.milestone)) {
        problems.push(`第 ${feature.line} 行：里程碑「${feature.milestone}」不在〈${MILESTONE_HEADING}〉的表裡；還沒排進里程碑的寫「${NONE}」`);
      }
      if (feature.milestone && !COUNTED.has(feature.status)) {
        problems.push(`第 ${feature.line} 行：「${feature.status}」的功能還沒談定或擱置了，不排進里程碑，里程碑寫「${NONE}」`);
      }
    }
  }
  for (const milestone of milestones) {
    const features = groups.flatMap((group) => group.features).filter((feature) => feature.milestone === milestone.id);
    if (milestone.status === '已完成' && features.some((feature) => feature.status !== '已完成')) {
      problems.push(`第 ${milestone.line} 行：里程碑「${milestone.id}」標了已完成，裡面還有沒完成的功能`);
    }
    if (milestone.status === '未開始' && features.some((feature) => feature.status !== '未開始')) {
      problems.push(`第 ${milestone.line} 行：里程碑「${milestone.id}」標了未開始，裡面已經有開工或完成的功能：改成進行中`);
    }
  }
  return { title, milestones, groups, problems };
}
