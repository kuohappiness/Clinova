# 程式品質：這個 repo 的設定

給 `code-quality` skill 讀，寫程式前必讀。這裡只寫對應與連結，通用的做法在 skill 裡；要改檢查工具或 hook 再讀 [hooks-and-tools.md](hooks-and-tools.md)。

## 角色

| 角色 | 由誰擔任 |
|---|---|
| 規劃者、實作者 | Claude |
| 獨立查核者 | 每次開一個沒參與實作、沒有歷史的新代理，最多 2 輪；要第 3 輪先在 PR 說明寫理由並告訴使用者。第一輪審整個 PR，第二輪只審上一輪之後的修正 |
| 整合者 | 開這件工作的 Claude：對照規格、核對審查的發現、照〈送審與合併〉處理 |

模型與等級寫在 [ai-collab.md〈模型對照表〉](../plans/ai-collab.md#模型對照表)。同一個代理檢查自己的成果不算獨立審查，所以驗收條件要先寫成能用程式判斷的句子。

### 送審與合併

- 哪一類怎麼審、誰合併，照 [ai-collab.md〈現在到哪一步〉](../plans/ai-collab.md#現在到哪一步)的表。
- **高風險的送審前先自己改壞一輪**：把這次改到的判斷（條件、邊界、錯誤處理、權限）逐一故意改壞，看有沒有測試失敗；沒有的補測試，送審請求寫出試了幾種、補了哪些。
- **審查請求**照 code-quality skill 的範本寫，第一句寫「先讀 AGENTS.md 與 docs/agents/quality.md」。發現由整合者逐項核對再修，不照單全收。
- **請使用者同意合併時**，一律寫「獨立查核：做了」或「獨立查核：沒做（原因）」；做了就寫模型、審了幾輪、最後一輪審到哪個 commit，之後還有沒有沒送審的修正。

## 檢查指令

| 什麼時候 | 跑什麼 |
|---|---|
| 每次提交、推送 | git hook 自動跑 `node tools/check.mjs`、`node tools/status-board.mjs --check` 與資訊外流的檢查。清單找不找得到用 `node tools/leak-scan.mjs --words-status` 看 |
| 推送前的那次提交、寫 PR 文字前 | `leak-read` skill；沒有發現才在提交訊息最後寫 `Leak-Read: clean` |
| 改了文件的狀態、技術債或規格的進度 | `node tools/feature-map-sync.mjs`、`node tools/tech-debt.mjs --check`、`node tools/close-check.mjs --check` |
| 改了 `tools/`、`scripts/`、`.githooks/`、`.claude/hooks/`、`.github/` | 先讀 [hooks-and-tools.md](hooks-and-tools.md)；`node --test tests/*.test.mjs` |

- 測試失敗時，修的過程只重跑失敗的那幾個檔，最後再跑一次全部。
- 測試資料：任何一層叫 `tests/`、`test/`、`__tests__/` 的資料夾裡，只放測試程式、`README.md` 與 `fixtures/`；`fixtures/` 的檔第一行寫產生器、種子與參數（寫法見 `tools/leak-scan.mjs` 的 `FIXTURE_HEADER`）。
- 擋錯了的軟規則，在程式檔的同一行寫 `leak-ok: 理由` 放行；Markdown、commit 訊息、分支名稱與 PR 文字不接受，改寫法。
- CI 的最後一關 `gate` 與 PR 說明的檢查 `handoff` 都要綠燈，`main` 才合得進去。

系統程式的技術選型還沒定案。`package.json`、`pnpm-workspace.yaml`、`tools/toolchain.json` 只是先放好的工具設定，不代表選型已定；定案後把型別檢查、各模組的測試加進這張表與 CI 的 `check`。

## 規格來源

- 決定：[docs/decisions/](../decisions/README.md) 的 D-ID；commit 訊息裡的 `(D-xxx)` 指的就是這裡。
- 任務規格：[docs/tasks/](../tasks/README.md)。

## 高風險範圍

做錯了改不回來、會影響真實的人或錢的範圍。合併前做足測試、請獨立查核者看，並由使用者決定合併：

1. **病人資料與病歷**：儲存、匯入匯出、刪改、修改紀錄。
2. **處方與醫令**：藥名、劑量、頻次、天數、總量，過敏與重複用藥的提示。
3. **批價與申報**：金額、點數、部分負擔、申報檔的內容與產生。
4. **健保卡與讀卡**：讀寫卡片、就醫序號、上傳。
5. **登入與權限**：帳號、密碼、誰看得到什麼、操作紀錄。
6. **與外部系統的資料交換**：匯入、匯出、同步；弄錯會默默遺失或重複。
7. **資料格式與升級**：資料庫結構、備份與還原、版本升級。
8. **提交前的檢查本身**：`tools/`、`scripts/`、`.githooks/`、`.claude/`、`.agents/`、`.github/`；資訊安全靠它擋，壞了會靜靜地放行。

其餘（畫面排版、文字、說明文件）做錯了改版修得回來，照一般的測試做。

## 測試分兩類

問「做錯了，之後改版改得回來嗎？」，一項一項分：

- **先看正常流程**：會擋住或弄錯正常使用的，照原本的驗收做完，不延後。
- **第 1 類**：高風險範圍涵蓋的，以及會默默弄壞資料的；合併前做足。說不準的歸這一類。
- **第 2 類**：其餘少數例外狀況；可以延後，寫成 [backlog〈技術債〉](../backlog.md#技術債)開頭「補測：」或「補做：」的一列。

## 卡關時的升級

除錯照 code-quality 的 `debug.md`，列出的假設都被推翻、或做不出能重現的指令，就算卡關。依序：

1. 同一個模型換成較高的推理等級，從第 1 步再做一次。
2. 交給沒參與的新代理從頭查：只給重現指令、錯誤訊息、相關檔案與基準 commit，不給前面的假設。
3. 都解不了，換能力更強的模型，附交接說明。會用掉大量額度的，先問使用者。

## 技術債清單

[backlog〈技術債〉](../backlog.md#技術債)；要在實際的電腦上才試得到的放 [backlog〈實機問題〉](../backlog.md#實機問題)。開工時 `node tools/in-flight.mjs [要改的路徑…]` 只印到期的列與和那些路徑有關的列。發生機率極低、這次不修的，記在 [backlog〈已知的限制〉](../backlog.md#已知的限制)。

## 里程碑

定義與順序寫在[功能地圖〈里程碑〉](../feature-map.md#里程碑)。里程碑完成時照 code-quality 的 `milestone.md` 做回顧與安全檢查，另外帶著清單掃一次整段歷史：先 `node tools/leak-scan.mjs --words-status` 確認找得到清單，再跑 `node tools/leak-scan.mjs --history`。
