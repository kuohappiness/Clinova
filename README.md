# Clinova

診所用的醫療資訊系統，規劃涵蓋掛號、看診、批價與健保申報，各功能以可獨立測試、獨立替換的模組組成。

> 目前在開發初期，還不能用於實際看診。

## 這個 repo 的公開規則

這是公開 repo，檔案、commit 訊息、分支名稱和 PR 都會永久公開。

- 不放任何真實的病人、診所或人員資料。範例與測試一律用虛構資料。
- 不放密碼、金鑰、憑證和內部網址。
- 不放院所專屬的設定與對接程式。

## 開始開發

需要 Git 與 Node.js 22 以上。取得程式後先執行一次：

```sh
sh scripts/setup.sh <禁用字清單的路徑>
```

這會啟用 commit 和 push 前的自動檢查，細節見[安裝步驟](docs/install.md)。檢查會擋下：

- 資料庫檔、試算表、壓縮檔、XML 匯出檔、憑證與 `.env`
- 金鑰、email、本機路徑、伺服器位址，以及檢查碼正確的身分證或居留證號
- 禁用字清單裡的任何詞，包含出現在檔名、分支名稱和 commit 訊息的情況

修改檢查程式後，執行 `node --test tests/*.test.mjs` 確認它仍然有效。

系統程式現在只有骨架，要跑起來見[系統程式的工具](docs/install.md#系統程式的工具)。

## 文件

| 想知道什麼 | 看哪裡 |
|---|---|
| AI 與人都要守的規則 | [AGENTS.md](AGENTS.md) |
| 從現在到完工的全部階段與任務 | [docs/plans/master-plan.md](docs/plans/master-plan.md) |
| 每個階段與功能做到哪 | [進度儀表板](https://kuohappiness.github.io/Clinova/)，由計畫書與 [docs/feature-map.md](docs/feature-map.md) 產生 |
| 正在做的工作 | [docs/roadmap.md](docs/roadmap.md) |
| 一件事怎麼從點子做到完成 | [docs/workflow.md](docs/workflow.md) |
| AI 怎麼分工、換手、審查與合併 | [docs/plans/ai-collab.md](docs/plans/ai-collab.md) |
| 為什麼這樣定 | [docs/decisions/](docs/decisions/README.md) |
