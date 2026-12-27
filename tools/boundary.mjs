// 模組界線的檢查（docs/decisions/D-003.md 第 4 點、modules/README.md）：pnpm boundary，CI 的 app 也跑。要先裝套件。
// 每個 apps/*、modules/*、packages/* 是一個套件；引用（import、export … from、import()）只准這幾種：
//   1. 相對路徑：不能跑出自己的套件；要上線的程式不能引用測試與設定檔。
//   2. 套件名稱：要寫在自己的 package.json。只有 tests/、e2e/ 與最外層的 *.config.ts 可以用 devDependencies，其餘只能用 dependencies。
//   3. 方向：apps 可以用全部；modules 可以用 packages 與別的 modules；packages 只能用 packages。
//   4. 別的套件只能從它的正門（@clinova/<名稱>）用；只有 apps 可以從 @clinova/<名稱>/server、/web 接上模組。入口寫在 exports，模組只准開這三個。
//   5. 自己的套件之間不能互相繞一圈。
//   6. 資料表：每個模組只能用自己的 schema（和資料夾同名，- 換成 _）。程式與 .sql 裡出現別的模組的「schema.」就擋，apps/ 與 packages/ 也一樣；
//      唯一的例外是 .sql 的外鍵（references 別的模組的表），方向由 apps/server/tests/schema.test.ts 照真的資料庫檢查。
//      測試與只給測試的套件（TEST_ONLY）不管；那些套件只能寫在 devDependencies，上線的程式用不到。
//   7. 修改資料：要上線的程式不直接用 updateTable、doUpdateSet、mergeInto、deleteFrom 與 SQL 的 update、delete（漏了版本會蓋掉或刪掉別人先存的），
//      改用 packages/database 的 updateRow、deleteRow。
//      真的要例外，在那一行寫「version-ok: 理由」。
// import() 的對象要直接寫成字串，檢查才看得到；require、createRequire 與 import.meta.glob 不准用。
// 看不到的：import.meta.resolve、自己拼出來的路徑與資料表名稱、CSS 的 @import、一句 drop 好幾個時後面的 core、drop extension、分成幾段接起來或中間夾註解的 update … set 與 delete from。平常用不到，審查時留意。
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'oxc-parser';

const SCOPE = '@clinova/';
const LAYERS = { apps: ['apps', 'modules', 'packages'], modules: ['modules', 'packages'], packages: ['packages'] };
const CODE = /\.[cm]?[jt]sx?$/;
const SQL = /\.sql$/i;
/** 只給測試與試用的套件：不連資料庫，或只連測試用的。 */
const TEST_ONLY = new Set(['testing', 'fake-data']);
const MODULE_ENTRIES = ['.', './server', './web'];
const SKIP = new Set(['node_modules', 'dist', 'test-results', 'playwright-report']);

const listDirs = (path) => (existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort() : []);

function filesIn(dir, wanted) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesIn(path, wanted) : wanted.test(entry.name) ? [path] : [];
  });
}

function parse(path, text) {
  const result = parseSync(path, text);
  if (result.errors.length) throw new Error(`讀不懂：${result.errors[0].message}`);
  return result;
}

const lineAt = (text, offset) => text.slice(0, offset).split('\n').length;

/**
 * 一個檔引用的對象：[{ target, line }]；target 是 null 表示看不出來。走整棵語法樹，所以型別裡的 import('…')、export {} from 也算；
 * 另外算進去的：Worker 常用的 new URL('….ts', import.meta.url)、檔案開頭的 /// <reference>。
 */
export function importsOf(path, text) {
  const { program, comments } = parse(path, text);
  const found = [];
  const add = (target, offset) => found.push({ target, line: lineAt(text, offset) });
  const literal = (node) => (node?.type === 'Literal' && typeof node.value === 'string' ? node.value : null);
  const isMeta = (node, name) => node?.type === 'MemberExpression' && node.object.type === 'MetaProperty' && node.property.name === name;
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return undefined;
    // import、export … from、import()、型別的 import('…') 都有 source。
    if (node.source && typeof node.source === 'object') add(literal(node.source), node.start);
    if (node.type === 'TSImportEqualsDeclaration' && node.moduleReference.type === 'TSExternalModuleReference') add(null, node.start);
    if ((node.type === 'CallExpression' && node.callee.name === 'require') || (node.type === 'Identifier' && node.name === 'createRequire')) add(null, node.start);
    if (isMeta(node, 'glob')) add(null, node.start);
    if (node.type === 'NewExpression' && node.callee.name === 'URL' && isMeta(node.arguments[1], 'url')) {
      const file = literal(node.arguments[0]);
      if (file && CODE.test(file)) add(/^[./]/.test(file) ? file : `./${file}`, node.start);
    }
    return Object.values(node).forEach(visit);
  };
  visit(program);
  for (const comment of comments) {
    const reference = /^\/\s*<reference\s+(path|types)\s*=\s*["']([^"']+)["']/.exec(comment.value);
    if (reference) add(reference[1] === 'path' && !reference[2].startsWith('.') ? `./${reference[2]}` : reference[2], comment.start);
  }
  return found;
}

const schemaOf = (folder) => folder.replaceAll('-', '_');
const FILE_NAME = '(?:[cm]?[jt]sx?|json|sql|css|html|md|csv|txt|svg|png|pdf)\\b';
/** Kysely 分開給 schema 與表名的寫法。 */
const SCHEMA_CALLS = new Set(['withSchema', 'id', 'table', 'ref', 'createSchema']);

/** 程式的字串裡用到哪些別人的 schema：[{ schema, line }]。schemas 是別的模組的。網址與路徑（前面是 /）、檔名不算。 */
export function schemasInCode(path, text, schemas) {
  const found = [];
  if (!schemas.length) return found;
  const mention = new RegExp(`(?<![\\w./])(${schemas.join('|')})"?\\s*\\.(?!\\s*${FILE_NAME})\\s*(?:["\\w*]|$)`, 'gi');
  const look = (value, node) => { for (const [, schema] of value.matchAll(mention)) found.push({ schema: schema.toLowerCase(), line: lineAt(text, node.start) }); };
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return undefined;
    if (node.type === 'Literal' && typeof node.value === 'string') look(node.value, node);
    if (node.type === 'TemplateElement') look(node.value.cooked ?? node.value.raw, node);
    if (node.type === 'CallExpression' && SCHEMA_CALLS.has(node.callee.property?.name ?? textOf(node.callee.property))) {
      for (const argument of node.arguments) if (schemas.includes(textOf(argument))) found.push({ schema: textOf(argument), line: lineAt(text, argument.start) });
    }
    return Object.values(node).forEach(visit);
  };
  visit(parse(path, text).program);
  return found;
}

// 沒有變數的樣板字串、加了 as 的字串，和直接寫字串一樣。
const textOf = (node) => (node?.type === 'TSAsExpression' ? textOf(node.expression) : node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : node?.value);

const UPDATE_CALLS = new Set(['updateTable', 'doUpdateSet', 'mergeInto', 'deleteFrom']);
const UPDATE_SQL = /\bupdate\s+(?:only\s+)?[\w".]+(?:\s*\.\s*[\w"]+)?(?:\s+(?:as\s+)?[\w"]+)?\s+set\b|\bdo\s+update\s+set\b|\bmerge\s+into\b|\bdelete\s+from\b|\btruncate\s+(?:table\s+|(?:only\s+)?"?\w+"?\s*\.\s*"?\w)/i;

/** 沒有經過 updateRow、deleteRow 就改或刪資料的行號；那一行寫了 version-ok 與理由的不算。 */
export function directUpdates(path, text) {
  const lines = text.split('\n');
  const found = new Set();
  const add = (offset) => {
    const line = lineAt(text, offset);
    if (!/version-ok: *\S/.test(lines[line - 1])) found.add(line);
  };
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return undefined;
    if (node.type === 'MemberExpression' && UPDATE_CALLS.has(node.computed ? textOf(node.property) : node.property.name)) add(node.property.start);
    // 解構拿出來的：const { updateTable } = trx。
    if (node.type === 'ObjectPattern') for (const { key } of node.properties) if (UPDATE_CALLS.has(key?.name ?? key?.value)) add(key.start);
    if (node.type === 'Literal' && typeof node.value === 'string' && UPDATE_SQL.test(node.value)) add(node.start);
    // 只在 sql`…` 裡看沒寫 schema 的 truncate：畫面樣式也有叫這個名稱的。
    if (node.type === 'TaggedTemplateExpression' && node.tag.name === 'sql' && /\btruncate\s/i.test(node.quasi.quasis.map(({ value }) => value.raw).join(' x '))) add(node.start);
    // 變數的位置補一個字，表名是變數的也看得到。
    if (node.type === 'TemplateLiteral' && UPDATE_SQL.test(node.quasis.map(({ value }) => value.raw).join(' x '))) add(node.start);
    return Object.values(node).forEach(visit);
  };
  visit(parse(path, text).program);
  return [...found].sort((a, b) => a - b);
}

/** 一個 .sql 檔的問題：[{ problem, line }]。own 是自己的 schema（packages/ 沒有），schemas 是別的模組的。 */
export function sqlProblems(text, { own, schemas }) {
  // 註解換成一樣長的空白，行號才不會跑掉；字串留著，動態組出來的 SQL 也要看。
  const sql = text.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (part) => (part.startsWith("'") ? part : part.replace(/[^\n]/g, ' ')));
  const found = [];
  const add = (problem, { index }) => found.push({ problem, line: lineAt(sql, index) });
  if (schemas.length) {
    for (const match of sql.matchAll(new RegExp(`(\\breferences\\s+)?(?<![\\w.])"?(${schemas.join('|')})"?\\s*\\.`, 'gi'))) {
      if (!match[1]) add(`用到別的模組的資料表：${match[2].toLowerCase()}。只有外鍵可以連過去`, match);
    }
  }
  if (own) {
    const created = /\bcreate\s+(?:or\s+replace\s+)?(?:(?:unlogged|materialized|recursive)\s+)*(table|view|function|procedure|aggregate|type|domain|sequence|schema)\s+(?:if\s+not\s+exists\s+)?("?\w+"?)(\s*\.)?/gi;
    for (const match of sql.matchAll(created)) {
      const isSchema = match[1].toLowerCase() === 'schema';
      if (match[2].replaceAll('"', '').toLowerCase() !== own || (!isSchema && !match[3])) add(`${match[1].toLowerCase()} 要建在自己的 schema：${own}`, match);
    }
  }
  if (own) {
    const shared = /\b(?:(?:alter|drop)\s+(?:schema\s+(?:if\s+exists\s+)?"?core\b|\w+\s+(?:if\s+exists\s+)?(?:only\s+)?"?core"?\s*\.)|(?:delete\s+from|update|insert\s+into|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?"?core"?\s*\.)/gi;
    for (const match of sql.matchAll(shared)) add('不能改共用的 core', match);
  }
  // 全部的升級檔共用一條連線：設定會帶到後面的檔，一次跑完和分幾次跑的結果就不一樣。
  for (const match of sql.matchAll(/(?<=(?:^|;|\bbegin\b)\s*)(?:set\s+(?!constraints\b)|reset\s)|\bset_config\s*\(/gi)) add('升級檔不改連線的設定（set）', match);
  for (const match of sql.matchAll(/\bsearch_path\b/gi)) add('不改 search_path：表名前面直接寫 schema', match);
  return found;
}

/** 測試與設定檔可以用 devDependencies；其餘都當成要上線的程式，不管放在哪個資料夾。 */
const isSource = (inside) => !/^(?:(?:tests|e2e)\/|[^/]+\.config\.[cm]?[jt]s$)/.test(inside);

/** 檢查整個 repo，回傳問題（檔案:行號 說明）。 */
export function checkBoundaries(root) {
  const problems = [];
  const packages = new Map();
  for (const layer of Object.keys(LAYERS)) {
    for (const folder of listDirs(join(root, layer))) {
      const dir = join(root, layer, folder);
      const where = `${layer}/${folder}/package.json`;
      if (!existsSync(join(dir, 'package.json'))) {
        problems.push(`${where}  沒有這個檔：每個資料夾都要是一個套件`);
        continue;
      }
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (manifest.name !== SCOPE + folder) problems.push(`${where}  名稱要是 ${SCOPE}${folder}`);
      const exported = manifest.exports ?? {};
      const entries = typeof exported === 'string' ? ['.'] : Object.keys(exported);
      if (layer === 'modules' && (!entries.length || entries.some((entry) => !MODULE_ENTRIES.includes(entry)))) problems.push(`${where}  exports 要寫，而且只能開 ${MODULE_ENTRIES.join('、')}`);
      packages.set(SCOPE + folder, { layer, folder, dir, where, entries, dependencies: manifest.dependencies ?? {}, devDependencies: manifest.devDependencies ?? {} });
    }
  }

  const modules = [...packages.values()].filter(({ layer }) => layer === 'modules').map(({ folder }) => schemaOf(folder));
  for (const self of packages.values()) {
    const own = self.layer === 'modules' ? schemaOf(self.folder) : undefined;
    const schemas = modules.filter((schema) => schema !== own);
    for (const [name, version] of Object.entries({ ...self.dependencies, ...self.devDependencies })) {
      // 換成別的名稱、連到資料夾的寫法會繞過下面照名稱的檢查。
      if (name.startsWith(SCOPE) ? version !== 'workspace:*' : !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) problems.push(`${self.where}  ${name} 的版本寫成 ${name.startsWith(SCOPE) ? 'workspace:*' : '確切的版本號'}，不用範圍、別名或路徑`);
    }
    const isTestOnly = self.layer === 'packages' && TEST_ONLY.has(self.folder);
    for (const name of Object.keys(self.dependencies)) {
      if (!isTestOnly && name.startsWith(SCOPE) && TEST_ONLY.has(name.slice(SCOPE.length))) problems.push(`${self.where}  只給測試的套件要寫在 devDependencies：${name}`);
      const target = packages.get(name);
      if (target && !LAYERS[self.layer].includes(target.layer)) problems.push(`${self.where}  ${self.layer} 不能用 ${target.layer}：${name}`);
    }
    for (const path of filesIn(self.dir, CODE)) {
      const file = relative(root, path).split(sep).join('/');
      let imports;
      try {
        imports = importsOf(path, readFileSync(path, 'utf8'));
      } catch (error) {
        problems.push(`${file}  ${error.message}`);
        continue;
      }
      for (const { target, line } of imports) {
        const problem = importProblem(target, { self, path, packages });
        if (problem) problems.push(`${file}:${line}  ${problem}`);
      }
      if (isTestOnly || !isSource(insideOf(self, path))) continue;
      for (const line of directUpdates(path, readFileSync(path, 'utf8'))) problems.push(`${file}:${line}  修改與刪除用 updateRow、deleteRow（packages/database），才會帶版本、不蓋掉別人先存的`);
      for (const { schema, line } of schemasInCode(path, readFileSync(path, 'utf8'), schemas)) problems.push(`${file}:${line}  用到別的模組的資料表：${schema}。要它的資料就用它的正門`);
    }
    for (const path of filesIn(self.dir, SQL)) {
      const inside = insideOf(self, path);
      if (!isSource(inside)) continue;
      if (!/^migrations\/[^/]+$/.test(inside) || !(own || self.folder === 'database')) problems.push(`${relative(root, path).split(sep).join('/')}  這裡的 .sql 不會跑：放在模組或 packages/database 的 migrations/`);
      for (const { problem, line } of sqlProblems(readFileSync(path, 'utf8'), { own, schemas })) problems.push(`${relative(root, path).split(sep).join('/')}:${line}  ${problem}`);
    }
  }
  return [...problems, ...cycles(packages)];
}

const insideOf = (self, path) => relative(self.dir, path).split(sep).join('/');

function importProblem(target, { self, path, packages }) {
  if (target === null) return '看不出引用了什麼：import() 直接寫字串，不用 require 與 import.meta.glob';
  const fromSource = isSource(insideOf(self, path));
  if (target.startsWith('.')) {
    const inside = insideOf(self, resolve(dirname(path), target));
    if (/^\.\.(?:\/|$)|(?:^|\/)node_modules(?:\/|$)/.test(inside)) return `相對路徑跑出自己的套件：${target}`;
    return fromSource && !isSource(inside) ? `要上線的程式不能引用測試與設定檔：${target}` : undefined;
  }
  if (/^(?:\/|file:|data:|https?:)/.test(target)) return `不用絕對路徑或網址：${target}`;
  if (isBuiltin(target)) return target.startsWith('node:') ? undefined : `內建的模組寫成 node:${target}`;
  const parts = target.split('/');
  const name = parts.slice(0, target.startsWith('@') ? 2 : 1).join('/');
  if (name === SCOPE + self.folder) return `自己的檔用相對路徑：${target}`;
  if (!(name in self.dependencies) && (fromSource || !(name in self.devDependencies))) {
    return name in self.devDependencies ? `要上線的程式不能用 devDependencies 的套件：${name}` : `沒有寫在 package.json：${name}`;
  }
  const other = packages.get(name);
  if (!other) return name.startsWith(SCOPE) ? `沒有這個套件：${name}` : undefined;
  if (fromSource && !LAYERS[self.layer].includes(other.layer)) return `${self.layer} 不能用 ${other.layer}：${name}`;
  if (target !== name && self.layer !== 'apps') return `只能從正門用別的套件：${name}，不是 ${target}`;
  if (!other.entries.includes(`.${target.slice(name.length)}`)) return `${other.where} 的 exports 沒有開這個入口：${target}`;
  return undefined;
}

/** 套件之間互相繞一圈的，每一圈報一次。只看 dependencies：測試用的不影響跑起來的程式。 */
function cycles(packages) {
  const problems = [];
  const done = new Set();
  const visit = (name, trail) => {
    if (trail.includes(name)) {
      problems.push(`套件繞成一圈：${[...trail.slice(trail.indexOf(name)), name].join(' → ')}`);
      return;
    }
    if (done.has(name)) return;
    for (const next of Object.keys(packages.get(name).dependencies)) if (packages.has(next)) visit(next, [...trail, name]);
    done.add(name);
  };
  for (const name of packages.keys()) visit(name, []);
  return problems;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const problems = checkBoundaries(fileURLToPath(new URL('..', import.meta.url)));
  if (problems.length) {
    console.error(`模組界線有 ${problems.length} 個問題：\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else console.log('模組界線沒有問題');
}
