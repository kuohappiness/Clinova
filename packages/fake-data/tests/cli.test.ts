import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, expect, test } from 'vitest';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'fake-data-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cli = (args: string[], timeZone = 'Asia/Taipei') => run(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, TZ: timeZone } });

test('存成檔；換一個時區再跑一次，一個字都不差', async () => {
  const { stdout } = await cli([]);
  expect(stdout).toContain('病人 100 位');
  await cli(['--out', 'again.json'], 'America/Los_Angeles');
  const text = readFileSync(join(dir, 'data/fake-data.json'), 'utf8');
  expect(readFileSync(join(dir, 'again.json'), 'utf8')).toBe(text);
  const file = JSON.parse(text);
  expect(file.fixture).toEqual({ generator: 'packages/fake-data/src/cli.ts', seed: 1, params: { patients: 100, asOf: '2026-12-25' } });
  expect(file.tables['patients.patient']).toHaveLength(100);
  expect(stdout).not.toMatch(/虛構|[A-Z][1289]\d{8}/);
});

test('設定都有用；自己產生過的檔可以覆蓋', async () => {
  await cli(['--out', 'b.json']);
  await cli(['--out', 'b.json', '--seed', '9', '--patients', '120', '--as-of', '2027-03-01']);
  expect(JSON.parse(readFileSync(join(dir, 'b.json'), 'utf8')).fixture).toMatchObject({ seed: 9, params: { patients: 120, asOf: '2027-03-01' } });
});

test('不覆蓋別的檔，設定不對就報錯', async () => {
  writeFileSync(join(dir, 'mine.json'), '{"mine": true}');
  await expect(cli(['--out', 'mine.json'])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('不覆蓋') });
  expect(readFileSync(join(dir, 'mine.json'), 'utf8')).toBe('{"mine": true}');
  await expect(cli(['--seed', 'abc'])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('--seed') });
  await expect(cli(['--unknown'])).rejects.toMatchObject({ code: 1 });
});
