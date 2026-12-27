// tools/migrations-locked.mjs 的測試：main 上記過的升級檔，檔案和指紋一起改也擋得下。執行：node --test tests/migrations-locked.test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const temps = [];
after(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

/** 一個暫時的 repo：main 記了兩個檔，目前在分出來的分支上。 */
function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'migrations-locked-'));
  temps.push(root);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(root, '.gitconfig-test'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('GIT_') && !['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'].includes(key)) delete env[key];
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@users.noreply.github.com', ...args], { cwd: root, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  const record = (lines) => {
    mkdirSync(join(root, 'apps/server'), { recursive: true });
    writeFileSync(join(root, 'apps/server/migrations.json'), JSON.stringify(lines));
    git('add', 'apps');
    git('commit', '-q', '-m', 'record');
  };
  git('init', '-q', '-b', 'main');
  record({ '0001-a.sql': 'a', '0002-b.sql': 'b' });
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '-b', 'work');
  const run = () => spawnSync(process.execPath, [join(REPO, 'tools/migrations-locked.mjs')], { cwd: root, encoding: 'utf8', env });
  return { git, record, run };
}

test('沒有改、只加新的檔：通過', () => {
  const { record, run } = makeRepo();
  assert.equal(run().status, 0);
  record({ '0001-a.sql': 'a', '0002-b.sql': 'b', '0003-c.sql': 'c' });
  assert.equal(run().status, 0);
  // 還沒合併的檔，在自己的分支上可以一直改。
  record({ '0001-a.sql': 'a', '0002-b.sql': 'b', '0003-c.sql': 'changed' });
  assert.equal(run().status, 0);
});

test('指紋變了、那一行不見了、改了檔名：擋下，說是哪一個', () => {
  for (const [lines, expected] of [
    [{ '0001-a.sql': 'a', '0002-b.sql': 'changed' }, /0002-b\.sql 的指紋變了/],
    [{ '0002-b.sql': 'b' }, /0001-a\.sql 不見了/],
    [{ '0001-z.sql': 'a', '0002-b.sql': 'b' }, /0001-a\.sql 不見了/],
  ]) {
    const { record, run } = makeRepo();
    record(lines);
    const { status, stderr } = run();
    assert.equal(status, 1);
    assert.match(stderr, expected);
  }
});

test('分出來之後 main 又加了檔：這個分支沒有它，不算改掉；把 main 合併進來之後就要有', () => {
  const { git, record, run } = makeRepo();
  git('checkout', '-q', 'main');
  record({ '0001-a.sql': 'a', '0002-b.sql': 'b', '0003-c.sql': 'c' });
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', 'work');
  assert.equal(run().status, 0);
  git('merge', '-q', 'main');
  record({ '0001-a.sql': 'a', '0002-b.sql': 'b' });
  assert.match(run().stderr, /0003-c\.sql 不見了/);
});

test('新檔的號碼和 main 上的一樣或更小：擋下；別人先合併的，這邊改號之後才過', () => {
  const { git, record, run } = makeRepo();
  git('checkout', '-q', 'main');
  record({ '0001-a.sql': 'a', '0002-b.sql': 'b', '0004-d.sql': 'd' });
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', 'work');
  for (const name of ['0003-c.sql', '0004-c.sql']) {
    record({ '0001-a.sql': 'a', '0002-b.sql': 'b', [name]: 'c' });
    assert.equal(run().status, 1);
    assert.match(run().stderr, new RegExp(`${name.replace('.', '\\.')} 的號碼要比 main 上最大的 4 還大`));
  }
  record({ '0001-a.sql': 'a', '0002-b.sql': 'b', '0005-c.sql': 'c' });
  assert.equal(run().status, 0);
});

test('比不出來（沒有 origin/main、main 上沒有那個檔）：不當成通過', () => {
  const { git, run } = makeRepo();
  git('update-ref', '-d', 'refs/remotes/origin/main');
  assert.equal(run().status, 1);
  const other = makeRepo();
  other.git('rm', '-q', '--cached', 'apps/server/migrations.json');
  other.git('commit', '-q', '-m', 'no record');
  other.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(other.run().status, 1);
});

test('CI 真的會跑，而且那個 job 拿得到整段歷史', () => {
  const history = /\n  history:\n([\s\S]*?)\n\n/.exec(readFileSync(join(REPO, '.github/workflows/check.yml'), 'utf8'))[1];
  assert.match(history, /fetch-depth: 0/);
  assert.match(history, /- run: node tools\/migrations-locked\.mjs/);
});
