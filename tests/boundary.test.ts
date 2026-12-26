// 模組界線的檢查（tools/boundary.mjs）的測試。副檔名是 .ts：要先裝套件，由 pnpm test 跑，不在 node --test 那一批裡。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { checkBoundaries } from '../tools/boundary.mjs';

let root = '';
afterEach(() => rmSync(root, { recursive: true, force: true }));

const pkg = (name: string, dependencies: Record<string, string> = {}, devDependencies: Record<string, string> = {}, exports: unknown = { '.': './src/index.ts', './server': './src/server/index.ts' }) =>
  JSON.stringify({ name: `@clinova/${name}`, exports, dependencies, devDependencies });
const workspace = (...names: string[]) => Object.fromEntries(names.map((name) => [`@clinova/${name}`, 'workspace:*']));

/** 一個沒有問題的小 repo，再蓋上 changes 裡的檔。 */
function check(changes: Record<string, string> = {}): string[] {
  root = mkdtempSync(join(tmpdir(), 'boundary-'));
  const files = {
    'apps/server/package.json': pkg('server', { ...workspace('visits', 'shared'), fastify: '1.0.0' }, { ...workspace('testing'), vitest: '1.0.0' }),
    'apps/server/src/main.ts': "import '@clinova/visits/server';\nimport Fastify from 'fastify';\nimport { join } from 'node:path';\nimport { a } from './a.ts';\nconst lazy = () => import('./a.ts');\nconst dist = new URL('../../web/dist', import.meta.url);\n",
    'apps/server/vitest.config.ts': "import { defineConfig } from 'vitest';\n",
    'apps/server/src/a.ts': "export { b } from '@clinova/shared';\n",
    'apps/server/tests/main.test.ts': "import { test } from 'vitest';\nimport { db } from '@clinova/testing';\nimport '../src/main.ts';\n",
    'modules/visits/package.json': pkg('visits', workspace('patients', 'shared')),
    'modules/visits/src/index.ts': "import type { Patient } from '@clinova/patients';\n",
    'modules/patients/package.json': pkg('patients'),
    'modules/patients/src/index.ts': 'export interface Patient {}\n',
    'packages/shared/package.json': pkg('shared'),
    'packages/shared/src/index.ts': 'export const b = 1;\n',
    'packages/testing/package.json': pkg('testing'),
    ...changes,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return checkBoundaries(root);
}

test('照規則寫的沒有問題', () => expect(check()).toEqual([]));

const visits = (line: string) => ({ 'modules/visits/src/index.ts': `\n${line}\n` });
const at = 'modules/visits/src/index.ts:2  ';
test('叫 require 的欄位不是引用', () => expect(check(visits('export const field = { require: true };'))).toEqual([]));

test.each([
  ['相對路徑跑到別的模組', visits("import '../../patients/src/index.ts';"), `${at}相對路徑跑出自己的套件：../../patients/src/index.ts`],
  ['export from 也算', visits("export * from '../../patients/src/index.ts';"), `${at}相對路徑跑出自己的套件：../../patients/src/index.ts`],
  ['import() 也算', visits("const x = () => import('../../patients/src/index.ts');"), `${at}相對路徑跑出自己的套件：../../patients/src/index.ts`],
  ['只引用型別也算', visits("import type { P } from '@clinova/patients/server';"), `${at}只能從正門用別的套件：@clinova/patients，不是 @clinova/patients/server`],
  ['沒寫在 package.json', visits("import 'zod';"), `${at}沒有寫在 package.json：zod`],
  ['模組用主程式', { ...visits("import '@clinova/server';"), 'modules/visits/package.json': pkg('visits', workspace('server')) }, `${at}modules 不能用 apps：@clinova/server`],
  ['共用的套件用模組', { 'packages/shared/package.json': pkg('shared', workspace('patients')) }, 'packages/shared/package.json  packages 不能用 modules：@clinova/patients'],
  ['src/ 用只給測試的套件', { 'apps/server/src/a.ts': "import 'vitest';\n" }, 'apps/server/src/a.ts:1  要上線的程式不能用 devDependencies 的套件：vitest'],
  ['用名稱引用自己', visits("import '@clinova/visits';"), `${at}自己的檔用相對路徑：@clinova/visits`],
  ['絕對路徑', visits("import '/tmp/x.ts';"), `${at}不用絕對路徑或網址：/tmp/x.ts`],
  ['內建模組沒寫 node:', visits("import 'fs';"), `${at}內建的模組寫成 node:fs`],
  ['看不出對象的 import()', visits('const x = (n: string) => import(n);'), `${at}看不出引用了什麼：import() 直接寫字串，不用 require 與 import.meta.glob`],
  ['樣板字串拼出來的 import()', visits('const x = (n: string) => import(`./${n}.ts`);'), `${at}看不出引用了什麼：import() 直接寫字串，不用 require 與 import.meta.glob`],
  ['require', visits("const x = require('../../patients/src/index.ts');"), `${at}看不出引用了什麼：import() 直接寫字串，不用 require 與 import.meta.glob`],
  ['型別裡的 import()', visits("type P = import('../../patients/src/index.ts').Patient;"), `${at}相對路徑跑出自己的套件：../../patients/src/index.ts`],
  ['typeof import()', visits("type P = typeof import('@clinova/patients/server');"), `${at}只能從正門用別的套件：@clinova/patients，不是 @clinova/patients/server`],
  ['空的 export from', visits("export {} from '../../patients/src/index.ts';"), `${at}相對路徑跑出自己的套件：../../patients/src/index.ts`],
  ['import x = require()', visits("import x = require('../../patients/src/index.ts');"), `${at}看不出引用了什麼`],
  ['createRequire', visits("import { createRequire } from 'node:module';"), `${at}看不出引用了什麼`],
  ['import.meta.glob', visits("const x = import.meta.glob('../../patients/src/*.ts');"), `${at}看不出引用了什麼`],
  ['Worker 的網址', visits("new Worker(new URL('../../patients/src/index.ts', import.meta.url));"), `${at}相對路徑跑出自己的套件：../../patients/src/index.ts`],
  ['/// <reference path>', visits('/// <reference path="../../patients/src/index.ts" />'), `${at}相對路徑跑出自己的套件：../../patients/src/index.ts`],
  ['/// <reference types>', visits('/// <reference types="vite/client" />'), `${at}沒有寫在 package.json：vite`],
  ['經過 node_modules', visits("import '../node_modules/@clinova/patients/src/index.ts';"), `${at}相對路徑跑出自己的套件：../node_modules/@clinova/patients/src/index.ts`],
  ['上線的程式引用測試的檔', { 'apps/server/src/a.ts': "import '../tests/main.test.ts';\n" }, 'apps/server/src/a.ts:1  要上線的程式不能引用測試與設定檔：../tests/main.test.ts'],
  ['不放在 src/ 的程式也算上線的', { 'apps/server/jobs/a.ts': "import 'vitest';\n" }, 'apps/server/jobs/a.ts:1  要上線的程式不能用 devDependencies 的套件：vitest'],
  ['apps 用模組沒有開的入口', { 'apps/server/src/a.ts': "import '@clinova/visits/src/secret.ts';\n" }, 'apps/server/src/a.ts:1  modules/visits/package.json 的 exports 沒有開這個入口：@clinova/visits/src/secret.ts'],
  ['模組沒寫 exports', { 'modules/patients/package.json': pkg('patients', {}, {}, null) }, 'modules/patients/package.json  exports 要寫，而且只能開 .、./server、./web'],
  ['模組多開入口', { 'modules/patients/package.json': pkg('patients', {}, {}, { '.': './src/index.ts', './*': './src/*' }) }, 'modules/patients/package.json  exports 要寫，而且只能開 .、./server、./web'],
  ['版本寫成範圍', { 'modules/patients/package.json': pkg('patients', { zod: '^1.0.0' }) }, 'modules/patients/package.json  zod 的版本寫成 確切的版本號，不用範圍、別名或路徑'],
  ['讀不懂的檔', visits('import {'), 'modules/visits/src/index.ts  讀不懂：'],
  ['名稱和資料夾不一樣', { 'modules/patients/package.json': pkg('people') }, 'modules/patients/package.json  名稱要是 @clinova/patients'],
  ['模組的資料夾沒有 package.json', { 'modules/billing/src/index.ts': '' }, 'modules/billing/package.json  沒有這個檔：每個資料夾都要是一個套件'],
  ['用別名連到別的套件', { 'modules/patients/package.json': pkg('patients', { zod: 'link:../visits' }) }, 'modules/patients/package.json  zod 的版本寫成 確切的版本號，不用範圍、別名或路徑'],
  ['自己的套件不寫 workspace:*', { 'modules/visits/package.json': pkg('visits', { '@clinova/patients': '1.0.0' }) }, 'modules/visits/package.json  @clinova/patients 的版本寫成 workspace:*，不用範圍、別名或路徑'],
  ['用不存在的套件', { ...visits("import '@clinova/ghost';"), 'modules/visits/package.json': pkg('visits', workspace('ghost')) }, `${at}沒有這個套件：@clinova/ghost`],
  ['繞成一圈', { 'modules/patients/package.json': pkg('patients', workspace('visits')) }, '套件繞成一圈：@clinova/visits → @clinova/patients → @clinova/visits'],
])('擋下：%s', (_name, changes, expected) => {
  const problems = check(changes);
  expect(problems.some((problem) => problem.startsWith(expected)), problems.join('\n')).toBe(true);
});
