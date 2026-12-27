// 已經在 main 上的升級檔不能改（modules/README.md〈資料表〉）：跑過的資料庫會拒絕啟動。
// apps/server/tests/schema.test.ts 拿 apps/server/migrations.json 記的指紋比對檔案；這裡擋「檔案和指紋一起改」：
// main 上記過的每一行都要還在、一個字都沒變；新加的檔，號碼要比 main 上最大的還大，不然跑過 main 的資料庫也會拒絕啟動。
// 用法：node tools/migrations-locked.mjs（CI 的 history 也跑，要有 origin/main 的歷史）；不對、或比不出來就 exit 1。
// 舊的行和「從 main 分出來的那一點」比：分出來之後別人加的檔，這個分支本來就沒有。號碼和 main 最新的比：別人先合併了，這邊就要改號。
// 檢查過了、還沒合併時別人先合併的，這裡看不到：合併前 main 有新的升級檔，就再推一次讓它重跑。
// 只用 Node 內建的模組，Node 20 以上直接跑。
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RECORD = 'apps/server/migrations.json';

/** 檔名開頭的流水號。 */
const numberOf = (name) => Number.parseInt(name, 10);

/** 哪幾個舊的升級檔被改了、新的號碼太小：一項一句；沒有問題就是空的。 */
export function changedMigrations(cwd, mainRef = 'refs/remotes/origin/main') {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const bases = git('merge-base', '--all', mainRef, 'HEAD').trim().split('\n');
  const now = JSON.parse(readFileSync(join(cwd, RECORD), 'utf8'));
  const recordAt = (commit) => JSON.parse(git('show', `${commit}:${RECORD}`));
  const changed = bases.flatMap((base) => Object.entries(recordAt(base))
    .filter(([name, sha256]) => now[name] !== sha256)
    .map(([name]) => `${name} ${name in now ? '的指紋變了' : '不見了'}`));
  const onMain = recordAt(mainRef);
  const last = Math.max(0, ...Object.keys(onMain).map(numberOf));
  const late = Object.keys(now).filter((name) => !(name in onMain) && numberOf(name) <= last && !changed.length)
    .map((name) => `${name} 的號碼要比 main 上最大的 ${last} 還大：改號`);
  return [...new Set([...changed, ...late])];
}

function runDirectly() {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (runDirectly()) {
  try {
    const problems = changedMigrations(process.cwd());
    if (problems.length) {
      console.error(`已經在 main 上的升級檔不能改（把它和 ${RECORD} 改回原樣，另外寫一個新的檔），新的檔號碼要接在後面：\n${problems.join('\n')}`);
      process.exitCode = 1;
    } else console.log('main 上的升級檔都沒有改，新的號碼都接在後面');
  } catch (error) {
    console.error(`比不出升級檔有沒有改過：${error.message}`);
    process.exitCode = 1;
  }
}
