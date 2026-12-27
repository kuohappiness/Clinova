# 安裝步驟

每個 clone 裝一次，約 1 分鐘。沒裝之前 git hook 不會檢查任何東西。

## 要先有的

- Git。
- Node.js 22 以上。檢查程式都用它跑；沒有 Node.js 時 commit 和 push 會被擋下，不會略過檢查。
- 禁用字清單：UTF-8 純文字檔，一行一個詞（整理後至少 2 個字），`#` 開頭是註解。放在 repo 外面，**不要提交**。

## 裝

在 repo 的資料夾執行：

```sh
sh scripts/setup.sh <禁用字清單的路徑>
```

Windows 在 Git Bash 裡執行。做完會看到「私人字詞清單：…，N 個字」和「已啟用 commit 與 push 前的檢查」。在 Claude 的雲端還會多一行，說 repo 的 Claude hook 已接到使用者設定。

清單改了，再執行一次。

## 確認真的會擋

```sh
git config core.hooksPath            # 要印出 .githooks
node tools/leak-scan.mjs --words-status
```

再請 Claude 執行 `git commit --dry-run --no-verify -m probe`，看到「已擋下」就是 Claude 的 hook 也生效了；放行了也不會做出 commit。

**雲端的專案討論串**：開到一半才第一次執行 `setup.sh` 時，Claude 的 hook 要到下一次開場才生效（2026-12-26 實測，這個指令沒有被擋）。git hook 馬上生效，提交與推送的內容照樣會檢查。要從開場就生效，照下一節建專用的環境。

## 讓雲端開場自動裝（建議）

替這個 repo 建一個專用的雲端環境，在它的安裝腳本貼上這段，並加環境變數 `LEAK_SCAN_WORDS`；值用瀏覽器打開 `tools/private-words.html` 產生，它是加了金鑰的雜湊，仍要當密碼看待。不要貼進和其他專案共用的環境。

```sh
for d in Clinova clinova; do
  if [ -f "$d/.claude/hooks/cloud-setup.mjs" ]; then
    (cd "$d" && CLAUDE_CODE_REMOTE=true CLAUDE_PROJECT_DIR="$PWD" node .claude/hooks/cloud-setup.mjs --setup-script) || echo "開場設定沒有做完"
    break
  fi
done

# PostgreSQL 18：測試系統程式用，不啟動、不建資料庫。
if [ ! -x /usr/lib/postgresql/18/bin/postgres ]; then
  (. /etc/os-release
    echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list
    apt-get update -qq && apt-get install -y -qq --no-install-recommends postgresql-18) || echo "PostgreSQL 18 沒有裝好"
fi
```

前半段會裝好 Node.js 26、pnpm 與套件。網路要放行 `apt.postgresql.org`。

沒有建之前：每次開工先執行上面的 `setup.sh`。

## 系統程式的工具

只有要跑系統程式或它的測試才裝；只改文件與檢查工具用不到。照上一節建了雲端環境的，開場就裝好了。

1. Node.js 26 與 pnpm：執行 `node tools/toolchain.mjs install node pnpm`，照固定的版本與 SHA-256 核對，裝在使用者的快取資料夾、不動系統的；它會印出要加進 PATH 的資料夾。
2. 套件：`pnpm install --frozen-lockfile`。
3. PostgreSQL 18：裝官方的版本。執行檔不在 `/usr/lib/postgresql/18/bin` 時，把環境變數 `CLINOVA_PG_BIN` 設成它的 `bin` 資料夾。測試自己起一個暫時的資料庫，測完就丟，不碰原有的；中途打斷而留下的，下一次測試時清掉。

| 要做什麼 | 指令 |
|---|---|
| 型別、模組界線、測試 | `pnpm typecheck`、`pnpm boundary`、`pnpm test` |
| 用真的瀏覽器跑一次 | `pnpm e2e`，會先打包畫面（第一次先跑 `pnpm --filter @clinova/web exec playwright install chromium`） |
| 啟動 | 先 `pnpm build`，把環境變數 `DATABASE_URL` 設成資料庫的連線字串，再 `pnpm start`；資料庫會先自動升級到這一版，連不上或升級失敗就不啟動，並說是哪一個檔 |

啟動後在同一台電腦打開 log 印出的網址，會看到「Clinova」和資料庫連線的狀態。在 Windows 上，測試的暫時資料庫還沒試過（[技術債](backlog.md#技術債)）。

## 讓 Gemini 的雲端能寫

只開放低風險的工作（[現在到哪一步](plans/ai-collab.md#現在到哪一步)）。使用者做一次，照順序。GitHub 的授權跟著帳號，不跟著 Antigravity 的專案，所以**第 6 步過了才叫它做正事，而且只在這個專案裡叫它寫**。

| 順序 | 在哪裡 | 怎麼設 | 做完會看到 |
|---|---|---|---|
| 1 | 自己電腦上的 repo 資料夾 | 用瀏覽器打開 `tools/private-words.html`，貼上禁用字清單，按產生，複製整串值。清單裡另外加一個測試字：自己編一個 10 個字母左右、沒有意思的英文字，不用文件或測試裡出現過的 | 顯示幾個字，和 `v1:` 開頭的一長串。值當密碼看待，不貼進對話 |
| 2 | Antigravity 的 New Project → Remote | 建一個 Clinova 專用的專案，先不加 repo；在 Project Settings → Environment 按 + Add variable，名稱 `LEAK_SCAN_WORDS`，值貼上第 1 步的 | 變數出現在這個專案，不是全域的 Settings |
| 3 | [GitHub 的應用程式設定](https://github.com/settings/installations) | Antigravity 的 Configure → Only select repositories，加入 Clinova | 清單多了 Clinova，不要選 All repositories |
| 4 | Antigravity 的 Project Settings → Resources | Add Resource，選 Clinova | 專案裡有 Clinova |
| 5 | 在那個專案開新的對話 | 請它跑 `node tools/cloud-guard/install.mjs --status` 和 `node tools/leak-scan.mjs --words-status`，先不要改檔 | 「在用」，而且清單的字數和第 1 步產生時顯示的一樣，不是 0 |
| 6 | 同一個對話 | 請它開一個測試分支，在 `docs/` 新增一個寫著測試字的檔，試著提交，不推送 | 提交被擋下，說有私人字詞清單裡的字；再請它把那個檔和分支刪掉 |

**讓它定時來領工作**（2026-12-27 試過一次可以用，見 [ai-collab.md〈Gemini 領工作〉](plans/ai-collab.md#gemini-領工作)）：在 Antigravity 網頁版的 Clinova 專案建一個雲端的 Automation，每小時一次，每次開新的對話，模型照[〈模型對照表〉](plans/ai-collab.md#模型對照表)選，指示貼這一句。2026-12-27 實際建立時一建好就是開著的，和官方說明寫的暫停不一樣，建完看一眼右邊的開關；要停就關掉它。

```text
照 AGENTS.md 和 docs/plans/ai-collab.md 的〈Gemini 領工作〉做一次。沒有可以領的工作就直接結束，不要留言，不要自己找事做。
```

要停用：把 Clinova 從第 3 步的清單拿掉，它就不能再寫。

## GitHub 設定（repo 擁有者做一次）

照順序做，保護規則**要等這些檔合併進 `main`、檢查綠燈之後**才匯入，不然所有 PR 都會卡住。第 4、5 步相反，要在 `pages.yml` 合併**之前**做，不然每次發佈都會失敗，直到打開為止。

| 順序 | 在哪裡 | 怎麼設 | 做完會看到 |
|---|---|---|---|
| 1 | [Settings → General](https://github.com/kuohappiness/Clinova/settings) | 勾 Allow auto-merge、Automatically delete head branches；取消 Wikis、Issues、Projects | repo 上方的 Issues、Projects、Wiki 分頁消失 |
| 2 | [Settings → Actions → General](https://github.com/kuohappiness/Clinova/settings/actions) | Workflow permissions 選 Read repository contents，取消 Allow GitHub Actions to create and approve pull requests | 兩項存檔後維持不變 |
| 3 | [Settings → Rules → Rulesets](https://github.com/kuohappiness/Clinova/settings/rules) | New ruleset → Import a ruleset，選 `.github/ruleset-main.json`，按 Create | 清單出現 `main`，狀態是 Active；直接推 `main` 會被拒絕。AI 用 `gh api repos/kuohappiness/clinova/rulesets` 看得到這一條，才開始用自動合併 |
| 4 | [Settings → Pages](https://github.com/kuohappiness/Clinova/settings/pages) | Source 選 GitHub Actions，選了就生效 | 合併之後，[進度儀表板](https://kuohappiness.github.io/Clinova/)打得開 |
| 5 | [Settings → Environments → github-pages](https://github.com/kuohappiness/Clinova/settings/environments) | Deployment branches 只留 `main`；還沒有這個環境就按 New environment 建一個同名的 | 清單只有 `main` 一條 |

## 升級與移除

- 規則更新後：`git pull` 就會用新的 git hook。Claude 的 hook 有改時，在雲端再執行一次 `setup.sh`。
- 移除：`git config --unset core.hooksPath`，再刪掉 `.git/blocklist.txt`。只在不再用這個 clone 時做；AI 不做這一步。
