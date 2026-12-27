// 匯入代碼檔的指令，照人會用的方式跑（docs/tasks/code-files.md〈怎麼用〉）。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate, readMigrations } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';

const CLI = fileURLToPath(new URL('../src/import-codes.ts', import.meta.url));
const HEADER = '診療項目代碼,健保支付點數,生效起日,生效迄日,英文項目名稱,中文項目名稱,備註\n';
let database: TestDatabase;
let folder = '';
beforeAll(async () => {
  database = await startTestDatabase();
  folder = mkdtempSync(join(tmpdir(), 'import-codes-'));
  writeFileSync(join(folder, 'fee.csv'), `${HEADER}00001X,100,20210301,29101231,,虛構診察費,\n00002X,一百,20210301,29101231,,虛構診察費,\n`);
});
afterAll(async () => {
  await database?.stop();
  rmSync(folder, { recursive: true, force: true });
});

function run(args: string[], url = database.url, cwd = folder) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, DATABASE_URL: url } });
  return { status, stdout, stderr };
}
const FEE = ['fee', 'fee.csv', '--date', '2026-12-01'];

test('資料表還沒建好：說要先啟動主程式', () => {
  expect(run([...FEE, '--min-rows', '1'])).toMatchObject({ status: 1, stderr: '資料表還沒建好：先啟動一次主程式（pnpm start）\n' });
});

test('印出筆數與不收的原因，完整的清單另外存；有不收的，結束代碼是 2', async () => {
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  const { status, stdout, stderr } = run([...FEE, '--min-rows', '1']);
  const report = '醫療服務給付項目及支付標準：檔裡 2 列＝新增 1＋沒變 0＋更新 0＋不收 1\n不收的 1 筆\n  第 3 列：價格看不懂：一百\n';
  expect({ status, stderr }).toEqual({ status: 2, stderr: '' });
  expect(stdout.startsWith(`${report}完整的清單：`)).toBe(true);
  const [saved] = readdirSync(join(folder, 'data'));
  expect(readFileSync(join(folder, 'data', saved!), 'utf8')).toBe(report);

  writeFileSync(join(folder, 'good.csv'), `${HEADER}00001X,100,20210301,29101231,,虛構診察費,\n`);
  expect(run(['fee', 'good.csv', '--date', '2026-12-01', '--min-rows', '1'])).toMatchObject({ status: 0, stdout: expect.stringContaining('沒變 1') });
});

test('清單存不了：不匯入；沒有匯入成功時，不留下空的清單', () => {
  const blocked = mkdtempSync(join(tmpdir(), 'import-codes-'));
  writeFileSync(join(blocked, 'data'), '');
  const args = ['fee', join(folder, 'fee.csv'), '--date', '2026-12-01', '--min-rows', '1'];
  expect(run(args, database.url, blocked)).toMatchObject({ status: 1, stdout: '', stderr: '沒有匯入：清單存不進 data/（EEXIST）\n' });
  rmSync(blocked, { recursive: true });

  const before = readdirSync(join(folder, 'data'));
  expect(run([...FEE, '--min-rows', '3']).status).toBe(1);
  expect(readdirSync(join(folder, 'data'))).toEqual(before);
});

test('匯入了，清單卻寫不進去（磁碟滿）：說已經匯入，完整的清單直接印出來', () => {
  const rows = Array.from({ length: 12 }, (_, at) => `0010${String(at).padStart(2, '0')},一百,20210301,29101231,,虛構診察費,\n`).join('');
  writeFileSync(join(folder, 'many.csv'), `${HEADER}00002X,100,20210301,29101231,,虛構診察費,\n${rows}`);
  // ulimit -f 0：建得出空的檔，寫不進內容。
  const { status, stdout, stderr } = spawnSync('sh', ['-c', 'ulimit -f 0; exec "$@"', 'sh', process.execPath, CLI, 'fee', 'many.csv', '--date', '2026-12-01', '--min-rows', '1'], { cwd: folder, encoding: 'utf8', env: { ...process.env, DATABASE_URL: database.url } });
  expect({ status, lines: stdout.match(/價格看不懂/g)?.length }).toEqual({ status: 2, lines: 12 });
  expect(stderr).toMatch(/^已經匯入，但清單存不進 .+（EFBIG）/);
});

test('檔案不完整：說整批不匯入', () => {
  expect(run([...FEE, '--min-rows', '3'])).toMatchObject({ status: 1, stdout: '', stderr: '整批不匯入，資料庫沒有動：只有 2 列，至少要有 3 列：檔案可能不完整\n' });
});

test.each([
  ['沒有日期', ['fee', 'fee.csv'], '用法：'],
  ['沒有這一種', ['toString', 'fee.csv', '--date', '2026-12-01'], '用法：'],
  ['多給一個檔', [...FEE, 'other.csv'], '用法：'],
  ['日期的寫法不對', ['fee', 'fee.csv', '--date', '1151201'], '日期要寫成 YYYY-MM-DD'],
  ['沒有那一天', ['fee', 'fee.csv', '--date', '2026-02-30'], '--date 不能是未來'],
  ['日期是未來', ['fee', 'fee.csv', '--date', '2999-01-01'], '--date 不能是未來'],
  ['列數不是數字', [...FEE, '--min-rows', '0'], '--min-rows 要是 1 以上的整數'],
  ['沒有這個選項', [...FEE, '--force'], "Unknown option '--force'"],
  ['檔案不在', ['fee', 'none.csv', '--date', '2026-12-01'], '沒有完成（ENOENT）'],
])('用法不對：%s', (_name, args, message) => {
  const { status, stderr } = run(args);
  expect({ status, stderr }).toEqual({ status: 1, stderr: expect.stringContaining(message) });
});

test('資料庫連不上：不印出連線的內容', () => {
  const { status, stderr } = run(FEE, 'postgres://nobody:made-up@127.0.0.1:1/none');
  expect(status).toBe(1);
  expect(stderr).not.toMatch(/made-up|nobody|127/);
});
