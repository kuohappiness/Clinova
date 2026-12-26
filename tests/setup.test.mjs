// 安裝步驟（scripts/setup.sh）與 git hook 一起測：真的執行 setup.sh、git commit、git push，看該擋的有沒有擋、該過的有沒有過。
// Windows 的 CI 也跑這支：電腦上用的是 Git for Windows 的 sh。
// 執行：node --test tests/setup.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const WINDOWS = process.platform === 'win32';
const base = mkdtempSync(join(tmpdir(), 'clinova-setup-'));
after(() => rmSync(base, { recursive: true, force: true }));

// 資料夾名稱帶空白與中文：repo 可能放在這種路徑。
const work = join(base, '工作 資料夾');
const remote = join(base, 'remote.git');
const list = join(base, 'list.txt');
const env = {
  ...process.env, CLAUDE_CODE_REMOTE: '', LEAK_SCAN_WORDS: '', GITHUB_ACTIONS: 'true', GIT_CONFIG_GLOBAL: join(base, 'none'), GIT_CONFIG_NOSYSTEM: '1',
};
for (const key of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE', 'GIT_PREFIX', 'GIT_EDITOR']) delete env[key];
const run = (command, args, options = {}) => spawnSync(command, args, { cwd: work, env, encoding: 'utf8', ...options });
const git = (...args) => run('git', args);
const ok = (...args) => {
  const result = git(...args);
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}${result.stderr}`);
  return result.stdout.trim();
};
const blocked = (result, pattern) => {
  assert.notEqual(result.status, 0, '應該擋下');
  assert.match(result.stderr, pattern);
};
const write = (path, text) => {
  mkdirSync(dirname(join(work, path)), { recursive: true });
  writeFileSync(join(work, path), text);
};
/** 整個資料夾複製過去。不用 cpSync：Windows 的 Node 22 會把目的地路徑裡的中文弄成亂碼，檔案跑到別的資料夾。 */
const copyDir = (from, to) => {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) copyDir(join(from, entry.name), join(to, entry.name));
    else copyFileSync(join(from, entry.name), join(to, entry.name));
  }
};
const READ = '改動\n\nLeak-Read: clean';
let start;

before(() => {
  mkdirSync(work);
  assert.equal(run('git', ['init', '-q', '--bare', remote]).status, 0);
  ok('init', '-q', '-b', 'main');
  ok('config', 'user.name', 'Claude');
  ok('config', 'user.email', ['test', 'users.noreply.github.com'].join('@'));
  ok('config', 'core.autocrlf', 'false');
  ok('remote', 'add', 'origin', remote);
  for (const dir of ['scripts', '.githooks', 'tools']) copyDir(join(REPO, dir), join(work, dir));
  write('docs/roadmap.md', [
    '# 開發現況', '', '## 現在在哪裡', '', '| 工作 | 狀態 | 下一步 | 等誰 | 入口 |', '|---|---|---|---|---|', '',
    '## 等觸發點', '', '| 工作 | 觸發點 | 入口 |', '|---|---|---|', '',
    '## 已完成', '', '最新的在最上面，由 `node tools/status-board.mjs` 產生。', '', '| 日期 | 工作 |', '|---|---|', '',
  ].join('\n'));
  ok('add', '-A');
  for (const hook of ['commit-msg', 'pre-commit', 'pre-merge-commit', 'pre-push']) {
    if (!WINDOWS) chmodSync(join(work, '.githooks', hook), 0o755);
    ok('update-index', '--chmod=+x', `.githooks/${hook}`);
  }
  ok('-c', 'core.hooksPath=.githooks-none', 'commit', '-q', '-m', READ);
  writeFileSync(list, '# 註解\r\n\r\n禁用詞甲\r\nSecretCo\r\nX:\\Dir\\\r\n');
  start = ok('rev-parse', 'HEAD');
});

describe('setup.sh', () => {
  test('沒有給清單、清單不存在、清單只有註解：不啟用，exit 1', () => {
    assert.equal(run('sh', ['scripts/setup.sh']).status, 1);
    assert.equal(run('sh', ['scripts/setup.sh', join(base, 'missing.txt')]).status, 1);
    writeFileSync(join(base, 'empty.txt'), '# 只有註解\n\n');
    blocked(run('sh', ['scripts/setup.sh', join(base, 'empty.txt')]), /清單裡沒有任何詞/);
    // 縮排的註解、開頭有 BOM 的註解：讀出來一樣沒有字，不能當成裝好了。
    for (const [name, bytes] of [['indent.txt', '  # 註解\n'], ['bom.txt', '\ufeff# 註解\n']]) {
      writeFileSync(join(base, name), bytes);
      blocked(run('sh', ['scripts/setup.sh', join(base, name)]), /清單裡沒有任何詞/);
    }
    assert.equal(existsSync(join(work, '.git', 'blocklist.txt')), false);
  });

  test('hook 開了、沒有清單：commit 擋下', () => {
    blocked(git('-c', 'core.hooksPath=.githooks', 'commit', '-q', '--allow-empty', '-m', '測試'), /找不到私人字詞清單/);
  });

  test('找不到 Node：說明原因，commit 照樣擋下', { skip: WINDOWS && 'Git for Windows 的 PATH 不好拿掉 node' }, () => {
    const bin = join(base, 'bin');
    mkdirSync(bin);
    for (const name of ['sh', 'git', 'tr', 'sed', 'mv', 'rm', 'dirname', 'basename']) {
      const path = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
      writeFileSync(join(bin, name), `#!/bin/sh\nexec ${path} "$@"\n`, { mode: 0o755 });
    }
    const bare = { env: { ...env, PATH: bin } };
    blocked(run('sh', ['scripts/setup.sh', list], bare), /沒有 Node\.js[\s\S]*都會被擋下/);
    blocked(run('git', ['commit', '-q', '--allow-empty', '-m', '測試'], bare), /找不到 Node\.js/);
  });

  test('從別的資料夾執行、清單用相對路徑：都裝在這個 repo', () => {
    const result = run('sh', [join(work, 'scripts', 'setup.sh'), 'list.txt'], { cwd: base });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /blocklist\.txt，3 個字/);
    assert.equal(ok('config', 'core.hooksPath'), '.githooks');
    assert.equal(readFileSync(join(work, '.git', 'blocklist.txt'), 'utf8'), '禁用詞甲\nSecretCo\nX:\\Dir\\\n');
  });

  test('清單用絕對路徑：裝得起來；新的清單有問題時保留原本的', () => {
    const result = run('sh', ['scripts/setup.sh', list]);
    assert.equal(result.status, 0, result.stderr);
    const installed = join(work, '.git', 'blocklist.txt');
    const before = readFileSync(installed, 'utf8');
    for (const [name, bytes] of [['utf16.txt', Buffer.from('\ufeff禁用詞乙\n', 'utf16le')], ['big5.txt', Buffer.from([0xa4, 0x40, 0xa4, 0xa4, 0x0a])], ['short.txt', '甲\n']]) {
      writeFileSync(join(base, name), bytes);
      blocked(run('sh', ['scripts/setup.sh', join(base, name)]), /這份清單不能用，沒有換上/);
      assert.equal(readFileSync(installed, 'utf8'), before, name);
      assert.equal(existsSync(`${installed}.new`), false, name);
    }
  });

  test('git 資料夾裡的清單壞成空的：commit 擋下，不是當成沒有要擋的字', () => {
    const installed = join(work, '.git', 'blocklist.txt');
    const before = readFileSync(installed);
    writeFileSync(installed, '');
    blocked(git('commit', '-q', '--allow-empty', '-m', '測試'), /清單裡沒有任何詞/);
    writeFileSync(installed, before);
  });
});

describe('裝好之後：commit', () => {
  // 號碼與金鑰標頭在執行時組成，這個檔自己才不會被擋下。
  const validId = 'A12345678' + '9';
  const invalidId = 'A12345678' + '8';
  const keyHeader = '-----BEGIN RSA PRIVATE' + ' KEY-----';
  const commitFile = (path, text) => {
    write(path, `${text}\n`);
    ok('add', '-f', '--', path);
    const result = git('commit', '-q', '-m', READ);
    ok('reset', '-q', '--hard', start);
    return result;
  };
  const FOUND = /檢查沒通過/;
  for (const [name, path, text] of [
    ['內容有禁用字', 'a.md', '前禁用詞甲後'],
    ['大小寫不同', 'a.md', 'x secretco x'],
    ['前後接著別的英文字', 'a.md', 'mysecretcompany'],
    ['有反斜線的禁用字', 'a.md', 'x:\\dir\\file'],
    ['中文檔名的內容', '中 文.md', '禁用詞甲'],
    ['檔名有禁用字', '禁用詞甲.md', 'ok'],
    ['檔名有禁用字，大小寫不同', 'SECRETCO.md', 'ok'],
    ['資料檔', 'a.CSV', 'ok'],
    ['資料檔，整個檔名就是副檔名', '.db', 'ok'],
    ['.env', '.env', 'ok'],
    ['.env.local', '.env.local', 'ok'],
    ['檢查碼正確的身分證號', 'a.md', `號碼 ${validId}。`],
    ['私密金鑰', 'a.md', keyHeader],
  ]) test(`擋下：${name}`, () => blocked(commitFile(path, text), FOUND));

  test('擋下：檔名有禁用字時，訊息不印出檔名', () => {
    const result = commitFile('SecretCo/a.md', '內容也有禁用詞甲');
    blocked(result, /檔名裡有私人字詞/);
    assert.doesNotMatch(result.stderr, /secretco/i);
  });
  test('擋下：子模組', () => {
    ok('update-index', '--add', '--cacheinfo', `160000,${start},vendor/x`);
    const result = git('commit', '-q', '-m', READ);
    ok('reset', '-q', '--hard', start);
    blocked(result, /子模組/);
  });
  test('擋下：子模組，.gitmodules 寫了 ignore = all', () => {
    write('.gitmodules', '[submodule "x"]\n\tpath = vendor/x\n\turl = ./x\n\tignore = all\n');
    ok('add', '.gitmodules');
    ok('update-index', '--add', '--cacheinfo', `160000,${start},vendor/x`);
    const result = git('commit', '-q', '-m', READ);
    ok('reset', '-q', '--hard', start);
    blocked(result, /子模組/);
  });
  test('擋下：連結或資料夾名稱有禁用字時，也不印出來', () => {
    const result = commitFile('a.md', '[x](SecretCo/none.md)');
    blocked(result, FOUND);
    assert.doesNotMatch(result.stderr, /secretco/i);
    const board = commitFile('docs/tasks/SecretCo.md', '# x\n\n> 狀態：亂寫');
    blocked(board, /檔名裡有私人字詞/);
    assert.doesNotMatch(`${board.stdout}${board.stderr}`, /secretco/i);
  });
  test('擋下：身分證號緊貼在其他字元中間', () => blocked(commitFile('a.md', `X${validId}0750101`), FOUND));
  test('擋下：作者或 committer 的 noreply 信箱有禁用字', () => {
    const bad = ['secretco', 'users.noreply.github.com'].join('@');
    for (const name of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) {
      blocked(run('git', ['commit', '-q', '--allow-empty', '-m', READ], { env: { ...env, [name]: bad } }), /外流檢查沒通過/);
    }
  });

  for (const [name, path, text] of [
    ['一般的內容', 'a.md', '沒有問題'],
    ['.env.example', '.env.example', 'ok'],
    ['檢查碼錯誤的身分證號', 'a.md', `號碼 ${invalidId}。`],
  ]) test(`放行：${name}`, () => {
    const result = commitFile(path, text);
    assert.equal(result.status, 0, result.stderr);
  });

  for (const [name, message] of [
    ['訊息有禁用字', '提到禁用詞甲'], ['訊息有禁用字，大小寫不同', 'about SECRETCO'], ['訊息有身分證號', validId],
  ]) test(`擋下：${name}`, () => blocked(git('commit', '-q', '--allow-empty', '-m', message), /外流檢查沒通過/));
});

describe('裝好之後：push', () => {
  const FOUND = /外流檢查沒通過/;
  // 略過本機的 hook 做出有問題的 commit，看 push 前擋不擋得到。
  const raw = (...args) => ok('-c', 'core.hooksPath=.githooks-none', ...args);
  const reset = () => ok('reset', '-q', '--hard', start);

  test('放行：乾淨的 commit；讀過稿的標記少了就擋', () => {
    ok('push', '-q', 'origin', 'main');
    raw('commit', '-q', '--allow-empty', '-m', '沒有讀稿');
    blocked(git('push', '-q', 'origin', 'main'), /Leak-Read/);
    reset();
  });
  test('擋下：先加後刪，中間的 commit 有禁用字', () => {
    write('a.md', '禁用詞甲\n');
    raw('add', 'a.md');
    raw('commit', '-q', '-m', READ);
    raw('rm', '-q', 'a.md');
    raw('commit', '-q', '-m', READ);
    blocked(git('push', '-q', 'origin', 'main'), FOUND);
    reset();
  });
  test('擋下：訊息有禁用字', () => {
    raw('commit', '-q', '--allow-empty', '-m', `提到禁用詞甲\n\nLeak-Read: clean`);
    blocked(git('push', '-q', 'origin', 'main'), FOUND);
    reset();
  });
  test('擋下：作者不在名單、作者有禁用字', () => {
    raw('-c', 'user.name=SecretCo', 'commit', '-q', '--allow-empty', '-m', READ);
    blocked(git('push', '-q', 'origin', 'main'), FOUND);
    reset();
  });
  test('擋下：noreply 信箱有禁用字；訊息宣告成別的編碼；檔名有禁用字時不印出檔名', () => {
    raw('-c', `user.email=${['secretco', 'users.noreply.github.com'].join('@')}`, 'commit', '-q', '--allow-empty', '-m', READ);
    blocked(git('push', '-q', 'origin', 'main'), FOUND);
    reset();
    raw('-c', 'i18n.commitEncoding=big5', 'commit', '-q', '--allow-empty', '-m', READ);
    blocked(git('push', '-q', 'origin', 'main'), /不是 UTF-8/);
    reset();
    write('SecretCo/a.pem', 'x\n');
    raw('add', '--', 'SecretCo/a.pem');
    raw('commit', '-q', '-m', READ);
    const result = git('push', '-q', 'origin', 'main');
    reset();
    blocked(result, /檔名裡有私人字詞/);
    assert.doesNotMatch(result.stderr, /secretco/i);
  });
  test('擋下：子模組，.gitmodules 寫了 ignore = all', () => {
    write('.gitmodules', '[submodule "x"]\n\tpath = vendor/x\n\turl = ./x\n\tignore = all\n');
    raw('add', '.gitmodules');
    raw('update-index', '--add', '--cacheinfo', `160000,${start},vendor/x`);
    raw('commit', '-q', '-m', READ);
    const result = git('push', '-q', 'origin', 'main');
    reset();
    blocked(result, /子模組/);
  });
  test('擋下：第一個 commit（沒有上一代）就放子模組，ignore = all', () => {
    write('.gitmodules', '[submodule "x"]\n\tpath = vendor/x\n\turl = ./x\n\tignore = all\n');
    raw('add', '.gitmodules');
    raw('update-index', '--add', '--cacheinfo', `160000,${start},vendor/x`);
    const root = raw('commit-tree', ok('write-tree'), '-m', READ);
    reset();
    blocked(git('push', '-q', 'origin', `${root}:refs/heads/root`), /子模組/);
  });
  test('擋下：committer 的 noreply 信箱有禁用字', () => {
    const bad = { ...env, GIT_COMMITTER_EMAIL: ['secretco', 'users.noreply.github.com'].join('@') };
    assert.equal(run('git', ['-c', 'core.hooksPath=.githooks-none', 'commit', '-q', '--allow-empty', '-m', READ], { env: bad }).status, 0);
    blocked(git('push', '-q', 'origin', 'main'), FOUND);
    reset();
  });
  test('擋下：沒宣告編碼、但位元組不是 UTF-8 的 commit 訊息', () => {
    // git 自己會補上編碼，所以直接做出物件。
    const head = ok('cat-file', 'commit', 'HEAD').split('\n\n', 1)[0].replace(/^parent .*\n/gm, '');
    const bytes = Buffer.concat([Buffer.from(`${head.replace(/^(tree .*)$/m, `$1\nparent ${start}`)}\n\n`), Buffer.from([0xb8, 0x54, 0xa5, 0xce]), Buffer.from('\n\nLeak-Read: clean\n')]);
    const made = run('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { input: bytes });
    assert.equal(made.status, 0, made.stderr);
    blocked(git('push', '-q', 'origin', `${made.stdout.trim()}:refs/heads/raw`), /不是 UTF-8/);
  });
  test('擋下：標籤的 tagger 信箱有禁用字、標籤訊息不是 UTF-8；放行：乾淨的標籤', () => {
    const push = (email, message) => {
      const head = `object ${start}\ntype commit\ntag v1\ntagger Claude <${email}@users.noreply.github.com> 1700000000 +0000\n\n`;
      const made = run('git', ['hash-object', '-t', 'tag', '-w', '--stdin'], { input: Buffer.concat([Buffer.from(head), message, Buffer.from('\n\nLeak-Read: clean\n')]) });
      assert.equal(made.status, 0, made.stderr);
      return git('push', '-q', 'origin', `${made.stdout.trim()}:refs/tags/v1`);
    };
    blocked(push('secretco', Buffer.from('版本')), FOUND);
    blocked(push('test', Buffer.from([0xb8, 0x54, 0xa5, 0xce])), /不是 UTF-8/);
    assert.equal(push('test', Buffer.from('版本')).status, 0);
  });
  test('擋下：直接推資料夾，檔名有禁用字時不印出檔名', () => {
    write('SecretCo/a.pem', 'x\n');
    raw('add', '--', 'SecretCo/a.pem');
    const tree = ok('write-tree');
    reset();
    const result = git('push', '-q', 'origin', `${tree}:refs/tags/tree`);
    blocked(result, /檔名裡有私人字詞/);
    assert.doesNotMatch(result.stderr, /secretco/i);
  });
  test('擋下：分支名稱有禁用字；放行：乾淨的分支、刪除分支', () => {
    blocked(git('push', '-q', 'origin', 'main:refs/heads/x-禁用詞甲'), FOUND);
    ok('push', '-q', 'origin', 'main:refs/heads/ok');
    ok('push', '-q', 'origin', ':refs/heads/ok');
  });
});
