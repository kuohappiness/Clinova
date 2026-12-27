# hook 與工具維運

改 `tools/`、`scripts/`、`.githooks/`、`.claude/hooks/`、`.github/`，或檢查出了問題要查原因時才讀。安裝步驟在 [install.md](../install.md)。

## 檢查工具的細節

- `scripts/setup.sh <清單>`：把清單複製到 git 資料夾裡的 `blocklist.txt`、設 `core.hooksPath`；在 Claude 的雲端再把 repo 的 hook 接到 `~/.claude/settings.json`。清單更新後再跑一次。
- `node tools/check.mjs`：提交前與 CI 都跑。查資訊外流、還沒填的空格、連到不存在的檔、git hook 的執行權限、鎖檔和裝好的套件、Windows 的檔名規則，以及最上層的資料夾有沒有寫進 [workflow.md〈資料夾總表〉](../workflow.md#資料夾總表)（漏寫的只看最上層；表裡寫了、repo 裡卻沒有的也擋）。
- `node tools/leak-scan.mjs`：外流的規則都在這一支（[D-001](../decisions/D-001.md)），git hook 與 Claude 的 hook 共用。
  - `.githooks/pre-commit`、`pre-merge-commit`：只看暫存區裡這次改到的檔。
  - `.githooks/commit-msg`：訊息、作者與 committer 的信箱（只准 noreply）與名稱（只准 `IDENT_NAMES` 裡的）、分支名稱、`Step:` 與 `Next:` 的格式。
  - `.githooks/pre-push`：這次要推的每個 commit，先加後刪的也掃；沒有被 `Leak-Read: clean` 涵蓋到的擋下。
  - CI 的 `history`：`--history` 掃 HEAD 走得到的每個 commit。CI 沒有私人字詞清單，只比對格式的規則。
  - 私人字詞清單的來源：git 資料夾裡的 `blocklist.txt`、電腦上的 `.local/private-words.txt`、環境變數 `LEAK_SCAN_WORDS`（用 `tools/private-words.html` 產生），找到的全部合起來比對。`blocklist.txt` 的字不分大小寫，前後接著別的字也算；環境變數那份看不到原文，5 個字以上的英文字才這樣算，更短的要獨立成字。擋下的訊息只寫檔名與行號，不印那個字；檔名本身有那個字時改印物件編號。
- `node tools/status-board.mjs`：從入口的狀態行產生 `docs/roadmap.md`；`--check` 對不上就擋。
- `node tools/feature-map-sync.mjs`：功能地圖每列的狀態和管它的規格對不上就擋。
- `node tools/plan-sync.mjs`：從規格的狀態算出計畫書每個任務與階段的狀態，再產生功能地圖的〈里程碑〉；`--check` 對不上、規格或談定的功能沒排進計畫就擋（[D-006](../decisions/D-006.md)）。
- `node tools/project-dashboard/build.mjs`：從計畫書與功能地圖產生進度儀表板，寫到 `dist/project-dashboard/`；`--live` 多列出開著的 PR 與到期的技術債（[D-002](../decisions/D-002.md)）。
- `node tools/tech-debt.mjs`、`node tools/close-check.mjs`：見 [workflow.md〈一段做完時〉](../workflow.md#一段做完時)。
- `node tools/handoff.mjs`：CI 的 `handoff` 查 PR 說明的四塊有沒有空欄，計畫編號在不在計畫書裡；只印欄名，不印說明的內容。
- `node tools/relay.mjs [PR 編號]`：印接力卡。只讀；印出前過外流偵測器，有發現就整張不印。
- `node tools/in-flight.mjs`：開場摘要（[workflow.md〈開工前先看〉](../workflow.md#開工前先看)）。
- `node tools/toolchain.mjs install node pnpm`：照 `tools/toolchain.json` 寫死的 SHA-256 核對再裝；雲端開場與 CI 的 `app` 都用它。
- `node tools/migrations-locked.mjs`：已經在 `main` 上的升級檔不能改；檔案和 `apps/server/migrations.json` 的指紋一起改也擋下。新檔的號碼要比 `main` 上最大的還大。
- `node tools/boundary.mjs`（`pnpm boundary`）：查模組界線，規則寫在檔案開頭；要先 `pnpm install`。它的測試是 `tests/boundary.test.ts`，由 `pnpm test` 跑。

## CI

`.github/workflows/check.yml` 只在 push 跑，權限只給讀，用到的 action 固定到 commit 的雜湊。

| job | 做什麼 |
|---|---|
| `scope` | 判斷這次是不是只改純文件；看不出來就當作不是 |
| `docs` | 每次都跑：`check.mjs` 與上面幾支文件的檢查 |
| `check` | 檢查工具與 hook 的測試（Node 22）；只改純文件時跳過 |
| `app` | 系統程式（Node 26）：套件和鎖檔對得上、型別、模組界線、測試、打包，再用真的瀏覽器跑一次；只改純文件時跳過 |
| `history` | 每次都跑：整段歷史的外流檢查，和升級檔的指紋有沒有被改 |
| `windows` | 在 Windows 上跑安裝步驟、git hook 與[實機測試程式](../../tools/device-probe/README.md)的測試；只改純文件時跳過 |
| `gate` | 上面都過才綠。`main` 的保護規則要它綠燈 |

新的 job 都要加進 `gate` 的 `needs`（`tests/status-board.test.mjs` 會查）。`handoff.yml` 在 PR 的說明改了時重跑，也是必過的檢查。

`pages.yml` 在合併到 `main` 之後與每小時發佈一次進度儀表板。只有它有寫入的權限，而且只能寫 Pages（`tests/project-dashboard.test.mjs` 會查）。發佈失敗時網頁停在上一版，不影響合併。

## Claude 的 hook

進入點是 `.claude/hooks/block-dangerous-git.mjs`（Bash、PowerShell）與 `guard-tools.mjs`（GitHub 的 MCP 工具、改檔工具）；規則在 `command-rules.mjs`、`tool-rules.mjs`、`word-list-rules.mjs`。

- **擋什麼**：[D-001](../decisions/D-001.md) 第 2、3 點，加上做了改不回來的幾條：force push、`git add -A`、`commit -a`、`reset --hard`、`clean -f`、`stash`、一次還原整個資料夾、`push --mirror` 與 `--prune`、`git am`。
- **寫上 GitHub 的文字**：`gh` 與 GitHub 的 MCP 工具送出的 PR、issue、留言與分支名稱，過同一支偵測器。執行前看不到內容的擋下（變數、`$(…)`、讀不到的檔）：先把內容寫成檔，再用另一個指令送出。
- **私人字詞清單**：用指令或改檔工具去讀、改清單的環境變數、`.local` 裡的清單檔與 git 資料夾裡的 `blocklist.txt`，擋下；後者只用 `scripts/setup.sh` 更新。
- **出錯就擋**：讀不懂輸入、規則載入失敗都 exit 2；hook 當掉或逾時靠 `onFailure: "block"`，要 Claude Code 2.1.295 以上。
- **專案討論串的雲端 session**：專案資料夾是 repo 的上一層，讀不到 repo 的 `.claude/settings.json`，所以由 `cloud-setup.mjs` 抄進 `~/.claude/settings.json`；重跑幾次結果一樣，使用者設定裡其他的東西不動。開到一半才第一次裝時，要到下一次開場才生效（[install.md〈確認真的會擋〉](../install.md#確認真的會擋)）。
- **看不到的寫法**：記在 [backlog〈已知的限制〉](../backlog.md#已知的限制)。

改了規則之後，除了 `node --test tests/*.test.mjs`，再用一個不會造成影響、應該被擋的呼叫試一次（例如寫一個暫存資料夾裡 `.git/` 底下的檔）。

## Gemini 雲端的外層腳本

Gemini 可以寫低風險的工作（[現在到哪一步](../plans/ai-collab.md#現在到哪一步)、[D-005](../decisions/D-005.md)）。2026-12-27 在私人的測試倉庫實測同一版程式：新對話一開始就「在用」，提交、推送、PR 文字與改 GitHub 設定共 30 項都符合預期；那次用的是明文的假清單，雜湊過的清單同一天照[設定步驟](../install.md#讓-gemini-的雲端能寫)試過，清單裡的字在提交時擋下。

Gemini 的雲端不執行 hook 設定檔，git hook 又看不到 `--no-verify`、force push 與 `gh`，所以在它的家目錄裝小腳本 `git`、`gh`、`curl`、`wget`，放在 PATH 最前面：先檢查，過了才叫真的那一支。程式在 `tools/cloud-guard/`，`.agents/environment.json` 讓新對話自動安裝。

| 要做什麼 | 指令 | 做完會看到 |
|---|---|---|
| 裝，或 `main` 的規則更新後重裝 | `node tools/cloud-guard/install.mjs` | 「裝好了」與規則取自哪個版本 |
| 看有沒有在用 | `node tools/cloud-guard/install.mjs --status` | 「在用」 |
| 移除 | `node tools/cloud-guard/install.mjs --remove` | 「拿掉了」 |

- 規則從 `origin/main` 取，不讀工作樹裡的；和 Claude 的 hook 共用同一套，`tools/cloud-guard/rules.mjs` 只加它沒有的：不准直接推 `main`、換掉連線對象、改保護的檔；`gh` 的寫入只放行列出來的幾種；合併與核准全擋。
- Claude、GitHub Actions、Windows 與 Mac 不用裝；其他 Linux 沒裝就擋下 commit 與 push。
- 私人字詞清單放在那個雲端的環境變數 `LEAK_SCAN_WORDS`，是雜湊過的版本，不交出原文。值帶著算雜湊的金鑰，**不要印出來**（`env`、`printenv`、`echo` 都不行，外層腳本擋不到這些）；只看字數就用 `node tools/leak-scan.mjs --words-status`。它不用跑 `scripts/setup.sh`：`core.hooksPath` 由外層腳本的安裝設好。
- **開 PR 要寫 `--head <分支>`**：它只抓 `main` 一個分支，不寫的話 `gh pr create` 會說要先推送（iStock 2026-12-23 實測）。
- **讀稿的檔**放在 repo 外、它自己的家目錄底下，讀 `/tmp` 會停在權限提示；讀稿用沒有歷史的子代理（iStock 2026-12-23 實測）。
- 它是護欄，不是隔離：用完整路徑叫 `gh`、自己寫程式打 GitHub 都擋不住。真正收得住的是給它的 GitHub 授權，與 `main` 的保護規則。
