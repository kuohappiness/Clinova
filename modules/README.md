# 模組

掛號、看診、批價、列印這類功能，一個功能一個資料夾（[D-003](../docs/decisions/D-003.md) 第 4 點）。現在有帳號（`accounts`）、代碼檔（`codes`）、病人資料（`patients`）、掛號（`registration`）、看診（`visits`）、處方與處置（`orders`）、批價（`billing`）與轉入（`imports`）：有資料表和幾個存檔的函式，代碼檔另外有[匯入](../docs/tasks/code-files.md)，都還沒有畫面。

## 一個模組的樣子

```text
modules/<名稱>/
  package.json     名稱是 @clinova/<名稱>；用到的套件都要列出來
  migrations/      資料表：一次改表一個 SQL 檔
  src/index.ts     正門：別的模組只能用這裡給的
  src/server/      主機的部分，由 apps/server 接上；tables.ts 是資料表的型別，由測試產生
  src/web/         畫面的部分，由 apps/web 接上
  tests/           這個模組自己的測試；用到瀏覽器型別的取名 .test.tsx
```

`package.json` 一定要寫 `exports`，只能開三個入口：`.`（正門）、`./server`、`./web`；沒有的就不列。套件寫確切的版本，自己的套件寫 `workspace:*`。

## 界線

`pnpm boundary` 會擋（CI 也跑），規則寫在 [`tools/boundary.mjs`](../tools/boundary.mjs) 開頭：

- 別的模組只能從正門用，不能直接引用它裡面的檔。
- 只給測試的套件寫在 `devDependencies`，只有 `tests/` 裡的檔能用。
- 模組可以用 `packages/` 與別的模組，不能反過來用 `apps/`；彼此不能繞成一圈。

**資料也一樣**：每個模組只讀寫自己的資料表，要別人的資料就用對方的正門。程式或 `.sql` 裡出現別的模組的 schema 就擋；只有升級檔的外鍵可以連過去，而且只能連到前面的模組。

## 資料表

欄位照[建立資料表](../docs/tasks/database-tables.md)的規格。共用的部分在 [`packages/database`](../packages/database/)：

- **改表**：在自己的 `migrations/` 加一個 SQL 檔，檔名是 `0009-做什麼.sql`，號碼全系統共用、接著最大的往下編。主程式啟動時自動補跑，失敗就整個退回、不啟動。
- **已經在 `main` 上的檔不改**，要改就加新的檔；改了的話，跑過它的資料庫會拒絕啟動。每加一個檔，把它的指紋補進 `apps/server/migrations.json`（測試失敗時會印出來）；`main` 上已經有的那幾行，CI 不准改。
- **schema 和資料夾同名**（`-` 換成 `_`）。每張表自己寫 `id`，建好後呼叫 `core.add_common_columns('schema.表')` 加上共同的欄位；文字、數字、日期用 `core.line`、`core.note`、`core.amount`、`core.day`。
- **只有轉入可以空白的欄位**：`check (欄位 is not null or core.may_be_missing(imported, review, '欄位'))`。
- **程式的型別**：改完表跑 `pnpm test apps/server/tests/schema.test.ts -u`，重新產生 `src/server/tables.ts`。
- **日期**：用 `asDay('2026-12-27')` 做，寫法不對當場丟錯；資料庫自己會把 `890101` 猜成 1989 年。巢狀讀取（`jsonArrayFrom` 這類）時，編號與金額先在 SQL 裡轉成文字；日期與金額彙整成陣列前先轉成 `date`、`numeric`。
- **存檔**：都包在 `saveAs(db, { account, host }, …)` 裡，資料庫才知道是誰、哪台電腦；修改用 `updateRow`、刪除用 `deleteRow`，都帶著讀到的版本，有人先改過就丟 `ChangedError`。不直接用 `updateTable`、`deleteFrom`：漏了版本會蓋掉或刪掉別人先存的，`pnpm boundary` 會擋；真的要例外，在那一行寫 `version-ok: 理由`。
- **掛號與改狀態**：走 `apps/server/src/visit-flow.ts` 的 `register`、`changeStatus`，空的就診與完診時間才會一起存。
- **改到就診底下的任何東西**（病歷、診斷、處方、處方箋、療程、執行、調劑、費用）：包在同一個檔的 `saveVisit` 裡，先帶著讀到的版本占住那一筆就診，存完再檢查資料庫擋不到的規矩。沒走它的，程式看不出來：兩邊同時存會變成兩份。收付款例外，只看自己的版本。要動就診的都先鎖掛號、再動就診，新的流程照這個順序。
- **更正與刪除**：更正病人、日期、健保或純自費用 `correctRegistration`，底下的由資料庫跟著改；刪一項處方用 `deleteOrderItem`（同一次存檔還要改別的，先刪，再拿它回傳的版本叫 `saveVisit`，不要放進 `saveVisit` 裡面），刪就診用 `deleteVisit`。連到別次就診的會先擋下，並列出是哪幾次。
- **轉入舊系統的資料**：走 `pnpm import-rows`（[規格](../docs/tasks/import-rows.md)）。加了一張可以轉入的表，就列進那個模組的 `IMPORT_TABLES`；交易裡有一段可以失敗的，用 `savePart`。
- **查同一個人的資料**：合併過的病歷不搬動資料，要一起查的是哪幾份，由主程式用病人資料模組的 `samePersonIds` 查好，別的模組拿編號查自己的表。
- 升級檔裡不寫 `commit`、`set`；可以延後的限制，要延後時自己寫 `set constraints all deferred`。模組拿掉了，它的升級檔也不刪。
- 事件、權限這類名稱寫成 `patients:changed`，不用句點，才不會被當成資料表擋下。
- 新的模組要先排進 `apps/server/tests/schema-rules.ts` 的 `ORDER`。
