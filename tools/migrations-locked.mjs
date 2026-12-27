// 已經在 main 上的升級檔不能改（modules/README.md〈資料表〉）：跑過的資料庫會拒絕啟動。
// apps/server/tests/schema.test.ts 拿 apps/server/migrations.json 記的指紋比對檔案；這裡擋「檔案和指紋一起改」：
// main 上記過的每一行都要還在、一個字都沒變。新加的行不管。
// 用法：node tools/migrations-locked.mjs（CI 的 history 也跑，要有 origin/main 的歷史）；不對、或比不出來就 exit 1。
// 和「從 main 分出來的那一點」比，不和 main 最新的比：分出來之後別人加的檔，這個分支本來就沒有。
// 只用 Node 內建的模組，Node 20 以上直接跑。
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RECORD = 'apps/server/migrations.json';

/** 哪幾個升級檔的指紋不見了或變了：一項一句；沒有問題就是空的。 */
export function changedMigrations(cwd, mainRef = 'refs/remotes/origin/main') {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const bases = git('merge-base', '--all', mainRef, 'HEAD').trim().split('\n');
  const now = JSON.parse(readFileSync(join(cwd, RECORD), 'utf8'));
  return [...new Set(bases.flatMap((base) => Object.entries(JSON.parse(git('show', `${base}:${RECORD}`)))
    .filter(([name, sha256]) => now[name] !== sha256)
    .map(([name]) => `${name} ${name in now ? '的指紋變了' : '不見了'}`)))];
}

function runDirectly() {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (runDirectly()) {
  try {
    const problems = changedMigrations(process.cwd());
    if (problems.length) {
      console.error(`已經在 main 上的升級檔不能改，把它和 ${RECORD} 改回原樣，另外寫一個新的檔：\n${problems.join('\n')}`);
      process.exitCode = 1;
    } else console.log('main 上的升級檔都沒有改');
  } catch (error) {
    console.error(`比不出升級檔有沒有改過：${error.message}`);
    process.exitCode = 1;
  }
}
