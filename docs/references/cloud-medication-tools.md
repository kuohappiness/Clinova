# 雲端藥歷整理工具

查證日期：2026-12-27。只讀過說明與程式碼，**沒有安裝，也沒有在健保的實際頁面上執行過**。

用在：[雲端藥歷](../plans/visit-flow.md#雲端藥歷)（在一台電腦查到，另一台同步看到）。

三個都是 Chrome 擴充功能，直接從健保醫療資訊雲端查詢系統的頁面讀出表格，再重新整理給醫師看。可以參考它們怎麼讀頁面、怎麼整理。**它們都沒有把資料送到另一台電腦的功能，這一段要自己做。**

## 比較

| 工具 | 看的版本 | 授權 | 最值得參考 |
|---|---|---|---|
| [雲端藥歷整理小幫手](https://github.com/xyzKIWI/CloudMedicationHelper) | 1.6.1，2026-11-06，commit `45acbe07dd` | MIT | 涵蓋的頁面最多、翻頁沒讀完會標示、有自動測試；**建議先看這個** |
| [藥看仔細 SeeUrMeds](https://github.com/cornguo/SeeUrMeds) | 0.5，2026-12-03，commit `1b4365018b` | MIT | 側欄的畫面、藥品外觀照、檢驗歸類 |
| [健保雲端藥歷分析器 2.0](https://github.com/leescot/NHITW_cloud_analyzer) | 1.0.42，2025-02-18，commit `8d0514c095` | MIT | 藥名精簡、檢驗縮寫、依藥理分類上色；這三個裡最久沒更新 |

日期是主分支最後一次提交的日期。要看當時的內容，在 GitHub 上用 commit 編號切換到那一版。授權原文在各自的 `LICENSE`。

## 要做什麼時看哪裡

路徑從各自的 repo 根目錄算。

| 要做的事 | 看哪個檔 |
|---|---|
| 讀用藥表格 | 小幫手 `src/content/10-medication.js`；SeeUrMeds `extension/core.js`，依表頭文字找欄位，也處理合併儲存格 |
| 自動翻頁，確認每一頁都讀到 | 小幫手 `src/content/60-navigation.js`：翻頁沒有確認成功就停下來，標示只讀到一部分 |
| 讀到一半換了病人 | 小幫手 `src/content/00-shared.js` 與 `src/content/60-navigation.js`：發現換人就中止，不混在一起；清掉結果並提醒在 `src/content/80-workflow.js` |
| 檢驗：讀取、歸類、趨勢 | 小幫手 `src/content/20-laboratory.js`；SeeUrMeds 的名稱對照 `extension/data/labs.json`；分析器的縮寫表 `labAbbreviations.js` |
| 影像與病理報告 | 小幫手 `src/content/30-reports.js` |
| 手術、出院病摘、過敏 | 小幫手 `src/content/40-records.js`；病摘開在另一個視窗時，用 `src/content/35-discharge-relay.js` 與 `src/background.js` 取得 |
| 顯示藥品外觀 | SeeUrMeds `extension/panel.js`，照片來自食藥署，藥名對許可證字號來自健保署的健保用藥品項 |
| 藥名精簡、依 ATC 藥理分類上色 | 分析器 `medicineProcessor.js`、`atc5ColorManager.js` |
| 用假資料測試 | 小幫手 `test-fixtures/` 與 `tests/`；SeeUrMeds `test/` |

## 資料處理

- **小幫手**：說明與程式註解都寫不連外、不持久保存；程式裡沒有找到連外的呼叫。使用者可以自己下載用藥的 JSON 檔或複製文字，下載的檔會留在電腦上。
- **SeeUrMeds**：說明寫不存檔、不上傳病人資料；會連到食藥署下載藥品照片與仿單，帶出的是圖片編號與許可證字號。仿單的查詢結果會在這台電腦暫存最多 7 天，不含病人身分。
- **分析器**：程式裡沒有找到把資料送出去的呼叫；用瀏覽器的同步儲存空間放設定。

## 我們不照做的

- **分析器把檢驗結果與影像報告內容印到瀏覽器的主控台**（`labProcessor.js`、`imageProcessor.js`）：我們的 log 不放病人資料。
- **小幫手整區沒讀到時，結果和複製的文字會直接省略那一區**，只在畫面上有一句籠統的提醒（`src/content/50-export.js`）：我們要寫明是哪一區沒讀到，不然會被當成沒有資料。

## 還沒確認的

- 在實際頁面上讀不讀得到、讀得完不完整。
- 健保署對使用這類擴充功能有沒有明文規定。
- 健保署的網頁改版後，照頁面讀取的做法可能失效，要有備案。

## 要用到程式碼時

- MIT 授權可以使用、修改，也可以用在商業產品；要保留原作者的版權與授權聲明，對方不負擔保責任。
- SeeUrMeds 的藥品資料屬於政府開放資料（健保署與食藥署），另外依「政府資料開放授權條款－第 1 版」使用，要註明來源。
