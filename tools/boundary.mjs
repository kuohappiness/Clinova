// 模組界線的檢查（docs/decisions/D-003.md 第 4 點、modules/README.md）：pnpm boundary，CI 的 app 也跑。要先裝套件。
// 每個 apps/*、modules/*、packages/* 是一個套件；引用（import、export … from、import()）只准這幾種：
//   1. 相對路徑：不能跑出自己的套件；要上線的程式不能引用測試與設定檔。
//   2. 套件名稱：要寫在自己的 package.json。只有 tests/、e2e/ 與最外層的 *.config.ts 可以用 devDependencies，其餘只能用 dependencies。
//   3. 方向：apps 可以用全部；modules 可以用 packages 與別的 modules；packages 只能用 packages。
//   4. 別的套件只能從它的正門（@clinova/<名稱>）用；只有 apps 可以從 @clinova/<名稱>/server、/web 接上模組。入口寫在 exports，模組只准開這三個。
//   5. 自己的套件之間不能互相繞一圈。
// import() 的對象要直接寫成字串，檢查才看得到；require、createRequire 與 import.meta.glob 不准用。
// 看不到的：import.meta.resolve、自己拼出來的路徑、CSS 的 @import。平常用不到，審查時留意。
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'oxc-parser';

const SCOPE = '@clinova/';
const LAYERS = { apps: ['apps', 'modules', 'packages'], modules: ['modules', 'packages'], packages: ['packages'] };
const CODE = /\.[cm]?[jt]sx?$/;
const MODULE_ENTRIES = ['.', './server', './web'];
const SKIP = new Set(['node_modules', 'dist', 'test-results', 'playwright-report']);

const listDirs = (path) => (existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort() : []);

function codeFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? codeFiles(path) : CODE.test(entry.name) ? [path] : [];
  });
}

/**
 * 一個檔引用的對象：[{ target, line }]；target 是 null 表示看不出來。走整棵語法樹，所以型別裡的 import('…')、export {} from 也算；
 * 另外算進去的：Worker 常用的 new URL('….ts', import.meta.url)、檔案開頭的 /// <reference>。
 */
export function importsOf(path, text) {
  const { program, comments, errors } = parseSync(path, text);
  if (errors.length) throw new Error(`讀不懂：${errors[0].message}`);
  const found = [];
  const add = (target, offset) => found.push({ target, line: text.slice(0, offset).split('\n').length });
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

  for (const self of packages.values()) {
    for (const [name, version] of Object.entries({ ...self.dependencies, ...self.devDependencies })) {
      // 換成別的名稱、連到資料夾的寫法會繞過下面照名稱的檢查。
      if (name.startsWith(SCOPE) ? version !== 'workspace:*' : !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) problems.push(`${self.where}  ${name} 的版本寫成 ${name.startsWith(SCOPE) ? 'workspace:*' : '確切的版本號'}，不用範圍、別名或路徑`);
    }
    for (const name of Object.keys(self.dependencies)) {
      const target = packages.get(name);
      if (target && !LAYERS[self.layer].includes(target.layer)) problems.push(`${self.where}  ${self.layer} 不能用 ${target.layer}：${name}`);
    }
    for (const path of codeFiles(self.dir)) {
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
