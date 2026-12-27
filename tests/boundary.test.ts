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
    'modules/patients/migrations/0001-patients.sql': "create schema patients;\n-- visits.visit 之後才有\ncreate table patients.patient (id bigint, name core.line);\ncreate index on patients.patient (name);\nselect core.add_common_columns('patients.patient');\n",
    'modules/patients/src/server/index.ts': "import { x } from './visits.ts';\nimport './visits.queries.ts';\nconst icon = '/icons/visits.big.svg', file = 'visits.csv', api = '/api/visits.list', event = 'visits:changed';\nexport const list = () => db.selectFrom('patients.patient as p').select('p.id');\n",
    'modules/patients/src/server/visits.ts': 'export const x = visits.length;\n',
    'modules/visits/migrations/0002-visits.sql': 'create schema visits;\ncreate table visits.visit (patient_id bigint references patients.patient, /* patients.x */ note text);\nset constraints all deferred;\nupdate visits.visit\n  set note = null;\n',
    'modules/visits/tests/visits.test.ts': "db.insertInto('patients.patient');\n",
    'packages/shared/package.json': pkg('shared'),
    'packages/database/package.json': pkg('database'),
    'packages/database/migrations/0003-core.sql': "create function core.f() returns void language plpgsql as $$ begin execute 'alter table x add y bigint references patients.patient'; end $$;\n",
    'packages/shared/src/index.ts': 'export const b = 1;\n',
    'packages/testing/package.json': pkg('testing'),
    'packages/fake-data/package.json': pkg('fake-data'),
    'packages/fake-data/src/index.ts': "export const tables = { 'patients.patient': [] };\n",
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
const query = (code: string) => ({ 'modules/visits/src/server/index.ts': `\n${code}\n` });
const queryAt = 'modules/visits/src/server/index.ts:2  用到別的模組的資料表：patients';
const migration = (sql: string) => ({ 'modules/visits/migrations/0004-more.sql': `-- 註解\n${sql}\n` });
const sqlAt = 'modules/visits/migrations/0004-more.sql:2  ';
const at = 'modules/visits/src/index.ts:2  ';
test('資料夾名稱有 - 的模組：schema 換成 _', () => {
  const folder = { 'modules/drug-stock/package.json': pkg('drug-stock'), 'modules/drug-stock/migrations/0005-stock.sql': 'create schema drug_stock;\ncreate table drug_stock.item (id int);\n' };
  expect(check(folder)).toEqual([]);
  rmSync(root, { recursive: true });
  expect(check({ ...folder, ...visits("db.selectFrom('drug_stock.item');") })).toEqual([`${at}用到別的模組的資料表：drug_stock。要它的資料就用它的正門`]);
});
test('叫 require 的欄位不是引用', () => expect(check(visits('export const field = { require: true };'))).toEqual([]));

test('改資料的例外要在那一行寫理由；測試裡不管', () => {
  expect(check({ ...query("db.updateTable('visits.visit'); // version-ok: 這裡自己帶了版本"), 'modules/visits/tests/visits.test.ts': "db.updateTable('visits.visit');\n" })).toEqual([]);
});

test('鎖住再讀、說明文字裡的 update 不算改資料', () => expect(check(query("sql`select id from visits.visit for update`; log('update 之後再 set'); const css = 'truncate text-sm'"))).toEqual([]));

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
  ['查別的模組的表', query("db.selectFrom('patients.patient')"), queryAt],
  ['查的時候取別名', query("db.innerJoin('patients.patient as p', 'p.id', 'v.patient_id')"), queryAt],
  ['手寫的 SQL', query('sql`select * from patients.patient`'), queryAt],
  ['手寫的 SQL 加引號、大寫、空白', query('sql`select * from "Patients" . "patient"`'), queryAt],
  ['表名用變數接', query('sql.raw(`select * from patients.${table}`)'), queryAt],
  ['字串接起來', query("sql.raw('select * from patients.' + table)"), queryAt],
  ['schema 分開給', query("db.withSchema('patients').selectFrom('patient')"), queryAt],
  ['名稱分開給', query("sql.id('patients', 'patient')"), queryAt],
  ['型別寫別的模組的表', query("interface Tables { 'patients.patient': { id: string } }"), queryAt],
  ['主程式直接查模組的表', { 'apps/server/src/a.ts': "db.selectFrom('visits.visit');\n" }, 'apps/server/src/a.ts:1  用到別的模組的資料表：visits'],
  ['共用的套件查模組的表', { 'packages/shared/src/index.ts': "db.selectFrom('visits.visit');\n" }, 'packages/shared/src/index.ts:1  用到別的模組的資料表：visits'],
  ['schema 用樣板字串給', query('db.withSchema(`patients`)'), queryAt],
  ['schema 加了 as', query("db.withSchema('patients' as 'patients')"), queryAt],
  ['用中括號叫 withSchema', query("db['withSchema']('patients')"), queryAt],
  ...["db.updateTable('visits.visit').set({})", "db['updateTable']('visits.visit')", 'db[`updateTable`]("visits.visit")', 'const { updateTable } = db', "db.insertInto('visits.visit').onConflict((c) => c.column('id').doUpdateSet({}))", "db.mergeInto('visits.visit')", "db.deleteFrom('visits.visit')", 'sql`delete from visits.visit`', 'sql`truncate visits.visit`', 'sql`truncate table ${table}`', 'sql`truncate ${table}`', 'sql`truncate only visit`',
    'sql`update visits.visit set note = null`', 'sql`update only "visits"."visit" as v set note = null`', 'sql`update visits.${table} set note = null`', 'sql`update ${table} set note = null`', "sql.raw('UPDATE visits.visit SET note = null')",
    'sql`insert into visits.visit values (1) on conflict (id) do update set note = null`', 'sql`merge into visits.visit using x on true when matched then delete`', "db.updateTable('visits.visit'); // version-ok:"]
    .map((code): [string, Record<string, string>, string] => [`沒帶版本就改：${code}`, query(code), 'modules/visits/src/server/index.ts:2  修改與刪除用 updateRow']),
  ...['alter domain core.amount drop constraint amount_scale', 'alter table only core.migration add x int', 'drop function if exists core.touch()', 'drop schema core cascade', 'delete from core.migration', 'update core.migration set name = null', 'insert into core.migration values (1)', 'merge into core.migration using x on true when matched then delete', 'truncate core.migration', 'truncate table "core".migration']
    .map((sql): [string, Record<string, string>, string] => [`改共用的 core：${sql}`, migration(`${sql};`), `${sqlAt}不能改共用的 core`]),
  ...["set timezone = 'UTC'", "select 1; set local timezone = 'UTC'", "do $$ begin set timezone = 'UTC'; end $$", 'reset all', "select set_config('timezone', 'UTC', true)"]
    .map((sql): [string, Record<string, string>, string] => [`改連線的設定：${sql}`, migration(`${sql};`), `${sqlAt}升級檔不改連線的設定`]),
  ['升級檔放在不會跑的地方', { 'packages/shared/migrations/0006-x.sql': 'select 1;' }, 'packages/shared/migrations/0006-x.sql  這裡的 .sql 不會跑'],
  ['升級檔放錯資料夾', { 'modules/visits/src/0006-x.sql': 'select 1;' }, 'modules/visits/src/0006-x.sql  這裡的 .sql 不會跑'],
  ['上線的程式用只給測試的套件', { 'packages/shared/package.json': pkg('shared', workspace('fake-data')) }, 'packages/shared/package.json  只給測試的套件要寫在 devDependencies：@clinova/fake-data'],
  ['升級檔改別的模組的表', migration('alter table patients.patient add x int;'), `${sqlAt}用到別的模組的資料表：patients。只有外鍵可以連過去`],
  ['升級檔加引號', migration('update "patients"."patient" set x = 1;'), `${sqlAt}用到別的模組的資料表：patients`],
  ['升級檔的函式讀別的模組', migration("create function visits.f() returns int language sql as $$ select id from patients.patient $$;"), `${sqlAt}用到別的模組的資料表：patients`],
  ['升級檔組出來的 SQL', migration("do $$ begin execute 'drop table patients.patient'; end $$;"), `${sqlAt}用到別的模組的資料表：patients`],
  ['外鍵後面又用到', migration('alter table visits.visit add foreign key (a) references patients.patient; delete from patients.patient;'), `${sqlAt}用到別的模組的資料表：patients`],
  ['表建在別的模組', migration('create table patients.extra (id int);'), `${sqlAt}table 要建在自己的 schema：visits`],
  ['表沒寫 schema', migration('create table if not exists extra (id int);'), `${sqlAt}table 要建在自己的 schema：visits`],
  ['表沒寫 schema，名稱剛好和模組一樣', migration('create table visits (id int);'), `${sqlAt}table 要建在自己的 schema：visits`],
  ['函式建在共用的地方', migration('create or replace function core.touch() returns int language sql as $$ select 1 $$;'), `${sqlAt}function 要建在自己的 schema：visits`],
  ['建別的 schema', migration('create schema extra;'), `${sqlAt}schema 要建在自己的 schema：visits`],
  ['改 search_path', migration('set search_path = patients;'), `${sqlAt}不改 search_path`],
])('擋下：%s', (_name, changes, expected) => {
  const problems = check(changes);
  expect(problems.some((problem) => problem.startsWith(expected)), problems.join('\n')).toBe(true);
});
