# 開發現況

三節都由 `node tools/status-board.mjs` 從 `docs/tasks/`、`docs/plans/` 入口的狀態行產生，不手改（[workflow.md](workflow.md#每類文件)）。

## 現在在哪裡

| 工作 | 狀態 | 下一步 | 等誰 | 入口 |
|---|---|---|---|---|
| AI 協作流程 | 實作中 | 派第一件低風險的程式給 Gemini，記進試用紀錄 | AI | [入口](plans/ai-collab.md) |
| Clinova 完整計畫書 | 實作中 | 做完最前面那個還沒過關的階段，剩哪幾項看各階段的表 | 使用者、AI | [入口](plans/master-plan.md) |
| 門診流程與空間配置 | 討論中 | 掛號的規格寫好了，接著談看診、批價、列印 | 使用者 | [入口](plans/visit-flow.md) |
| 轉入舊系統的資料 | 實作中 | 存檔這一半做好了，接著寫讀來源的那一半 | Claude | [入口](tasks/import-rows.md) |
| 掛號與病人狀態 | 規劃中 | 等帳號（2-1）與病人資料（2-2）做好，由 2-3 照著做 | AI | [入口](tasks/registration.md) |

## 等觸發點

| 工作 | 觸發點 | 入口 |
|---|---|---|
| 底層工具與開工前的準備 | 開始寫系統程式時，先做〈開工前先試〉 | [入口](plans/tech-stack.md) |

## 已完成

最新的在最上面，由 `node tools/status-board.mjs` 產生。

| 日期 | 工作 |
|---|---|
| 2026-12-27 | **資料表設計**：談定資料表怎麼存，各模組寫規格時照這份（已結案，[入口](plans/data-model.md)） |
| 2026-12-27 | **匯入代碼檔**：`pnpm import-codes` 匯入官方的 9 個檔，逐列比對都一樣（[結果](tasks/results/code-files.md)）（已合併，[入口](tasks/code-files.md)） |
| 2026-12-27 | **建立資料表**：三段的資料表都建好，每一條規格都有測試，整批虛構資料寫得進全部的表（[結果](tasks/results/database-tables.md)）（已合併，[入口](tasks/database-tables.md)） |
| 2026-12-27 | **產生虛構的病人與就診資料**：`pnpm fake-data` 產生整批虛構資料，逐欄對照規格的測試全過（已合併，[入口](tasks/fake-data.md)） |
