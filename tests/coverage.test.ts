// 新的模組一放進 modules/ 就查得到：每一種程式檔都有型別檢查，每一種測試檔都會跑。漏掉的話 CI 照樣綠燈，所以用假的模組試。
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const run = promisify(execFile);
const SOURCES = ['modules/visits/src/index.ts', 'modules/visits/src/server/routes.ts', 'modules/visits/src/web/Page.tsx', 'modules/visits/src/web/format.ts', 'packages/ui/src/Button.tsx'];
const TESTS = ['modules/visits/tests/a.test.ts', 'modules/visits/tests/b.spec.ts', 'modules/visits/tests/deep/c.test.tsx', 'apps/server/tests/d.test.ts', 'packages/shared/tests/e.test.ts', 'packages/ui/tests/f.test.tsx', 'apps/server/tests/g.test.tsx', 'tests/h.test.tsx'];

let root = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'coverage-'));
  for (const file of ['package.json', 'tsconfig.json', 'vitest.config.ts', 'apps/web/tsconfig.json']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(ROOT, file), join(root, file));
  }
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'));
  symlinkSync(join(ROOT, 'apps/web/node_modules'), join(root, 'apps/web/node_modules'));
  for (const file of [...SOURCES, ...TESTS]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "export const wrong: number = '不是數字';\n");
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('每一個檔的型別錯誤都抓得到', async () => {
  const outputs = await Promise.all(['tsconfig.json', 'apps/web/tsconfig.json'].map((config) =>
    run(join(ROOT, 'node_modules/.bin/tsc'), ['-p', config], { cwd: root }).then(() => '', (error) => error.stdout as string)));
  const found = outputs.join('').split('\n').filter((line) => line.includes('TS2322')).map((line) => line.split('(')[0]!.replace(/^(?:\.\.\/)+/, ''));
  expect([...new Set(found)].sort()).toEqual([...SOURCES, ...TESTS].sort());
}, 60_000);

test('每一種測試檔都會跑', async () => {
  const { stdout } = await run(join(ROOT, 'node_modules/.bin/vitest'), ['list', '--filesOnly'], { cwd: root });
  expect(stdout.trim().split('\n').sort()).toEqual([...TESTS].sort());
}, 60_000);
