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
```

沒有建之前：每次開工先執行上面的 `setup.sh`。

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
