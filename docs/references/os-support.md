# 各軟體需要的 Windows 版本與支援期限

查證日期：2026-12-27。以下僅整理各官方網站與公開技術文件所列之作業系統版本需求與支援期限；**只記錄官方事實，不建議 Clinova 支援到哪一版 Windows**。

內容只當資料參考，不是規格也不是決定（寫法見[參考資料寫法](README.md#寫法)）。

## 軟體最低 Windows 版本總表

| 軟體 | 參考版本／文件日期 | 最低／支援的 Windows 版本 | 額外條件與生命週期說明 | 官方來源 | 查證日期 |
|---|---|---|---|---|---|
| Google Chrome | 說明頁現行版（頁內未標版號） | Intel 處理器：Windows 10 以上，或 Windows Server 2016 以上；ARM 處理器：Windows 11 以上 | 需支援 SSE3 的 Intel Pentium 4 以上處理器；支援時間表對 Windows 10、11、Server 2016、2019、2022 均標註「尚未排定時間」停止支援（未另列 Server 2025）；Windows 7／8／8.1 與 Server 2012／2012 R2 最後支援版本為 Chrome 109 | [Chrome 瀏覽器系統需求](https://support.google.com/chrome/a/answer/7100626?hl=zh_Hant_TW) | 2026-12-27 |
| Microsoft Edge | 說明頁更新 2026-11-09（Edge 與 Edge for Business） | Windows Client：Windows 10 SAC 1709 以上、Windows 10 Enterprise 2015／2016／2019／2021 LTSC、Windows 10 IoT Enterprise（SAC、2019／2021 LTSC）、Windows 11、Windows 11 IoT Enterprise 2024 LTSC；Windows Server：2016／2019／2022／2025（LTSC）及 SAC | Edge 128 起停止支援不具 SSE3 的 CPU；官方載明 Windows 10 22H2 上的 Edge 與 WebView2 Runtime 至少持續更新至 2028 年 10 月，無需購買 Windows 10 ESU | [Microsoft Edge supported Operating Systems](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-supported-operating-systems) | 2026-12-27 |
| Node.js 26 | v26.15.1 LTS（2026-12-17；26.0.0 發布於 2026-05-05，預計 2027-10 進入維護、2029-04 結束支援） | **沒查到** Node.js 26 專屬分支的 `BUILDING.md` 原文；官方倉庫 `main` 分支（對應開發中的 Node.js 27 Alpha，2026-12 提交移除 Windows 10 與 Server 2016）目前列出：Windows x64 `>= Windows 11/Server 2022`（Tier 1）、Windows arm64 `>= Windows 11`（Tier 2） | 官方 `BUILDING.md` 通則聲明不支援已逾原廠支援期限（EoL）的作業系統平台 | [Node.js Releases](https://nodejs.org/en/about/previous-releases)、[Evolving the Node.js Release Schedule](https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule)、[nodejs/node `BUILDING.md`（`main`）](https://github.com/nodejs/node/blob/main/BUILDING.md) | 2026-12-27 |
| PostgreSQL | PostgreSQL 19.0（2026-11-19；支援至 2031-11-19）、18.7（支援至 2030-11-14）、17.12（2029-11-08）、16.16（2028-11-09）、15.20（2027-11-11） | 原生 Windows 版本文件：32 或 64 位元 **Windows 10 以上** | EDB 互動式安裝程式網頁列出實測的 64 位元 Windows Server 平台：18 為 Server 2025／2022、17 與 16 為 2022／2019、15 為 2019／2016（說明一般預期亦可在對應桌面版執行）；網頁表格尚未列入 19。EDB `REL-19` Windows 建置說明列建置機為 Windows 11 (64-bit) 或 Server 2022／2025 | [PostgreSQL 19 Platform-Specific Notes](https://www.postgresql.org/docs/current/installation-platform-notes.html)、[Windows installers](https://www.postgresql.org/download/windows/)、[Versioning Policy](https://www.postgresql.org/support/versioning/)、[edb-installers `README.windows.md`（`REL-19`）](https://github.com/EnterpriseDB/edb-installers/blob/REL-19/server/README.windows.md) | 2026-12-27 |
| 健保署讀卡機控制軟體 6.0（主控台元件） | 安裝手冊 2026-05-25 修訂（執行階段元件調整為 .NET Runtime 10.0） | 手冊原文：「建議使用 Windows 10 Version 1607+ 以上版本作業系統。」 | 需另裝 `.NET Runtime 10.0.* Windows x86` 與 `ASP.NET Core Runtime 10.0.* Windows x86`；.NET 10.0 官方支援清單（2026-09-28 更新）列 Windows 11（24H2–26H1、23H2 Enterprise）、Windows 10（21H2 E／IoT、1809 E、1607 E）及 Windows Server 2012–2025（2012／2012 R2 需 ESU），並明定不測試或不支援已結束原廠支援的 OS 版本 | [主控台元件－安裝手冊](https://www.nhi.gov.tw/ch/dl-82216-c250e301ea4343d8b68de32c86566803-1.pdf)、[.NET 10.0 Supported OS versions](https://github.com/dotnet/core/blob/main/release-notes/10.0/supported-os.md) | 2026-12-27 |

註：
- 讀卡機控制軟體 6.0 與傳統 5.x 的差異與其他公開文件，見[健保卡讀卡與就醫資料上傳](nhi-card.md)。
- 健保署 6.0 安裝手冊僅寫「建議使用」，未標明是否強制阻擋更舊版本。

## 各版 Windows 官方支援期限

Microsoft Lifecycle 頁面所有日期皆以太平洋時間（PT）顯示，部分頁面內文與表格會差 1 天，以下表格照官方表格欄記載，並於備註補充內文與延伸安全更新（ESU）說明。

### 用戶端版（Windows 10／Windows 11）

| 作業系統與版本 | 發行日期 | 主流支援／服務結束日 | 延伸支援結束日 | 付費 ESU 與備註 | 官方來源 | 查證日期 |
|---|---|---|---|---|---|---|
| Windows 10 Home and Pro（含 22H2） | 2015-07-29（22H2：2022-10-18） | 2025-10-15（PT；內文寫 2025-10-14） | —（採 Modern Lifecycle） | 22H2 為最後版本。商業／教育版（Enterprise、Education、Pro）ESU 最多 3 年：Y1 至 2026-10-13、Y2 至 2027-10-12、Y3 至 2028-10-10；家用版 Consumer ESU 支援頁寫保護至 2027-10-12 | [Windows 10 Home and Pro](https://learn.microsoft.com/en-us/lifecycle/products/windows-10-home-and-pro)、[Windows 10 ESU FAQ](https://learn.microsoft.com/en-us/lifecycle/faq/extended-security-updates)、[Windows 10 support has ended](https://support.microsoft.com/en-us/windows/deployment/updates-lifecycle/windows-10-support-has-ended-on-october-14-2025) | 2026-12-27 |
| Windows 10 Enterprise LTSC 2019 | 2018-11-13 | 2024-01-10 | 2029-01-10 | 採 Fixed Lifecycle | [Windows 10 Enterprise LTSC 2019](https://learn.microsoft.com/en-us/lifecycle/products/windows-10-enterprise-ltsc-2019) | 2026-12-27 |
| Windows 10 Enterprise LTSC 2021 | 2021-11-16 | 2027-01-13 | — | 採 Fixed Lifecycle（5 年主流支援）；表格列 ESU Y1（2027-01-13～2028-01-11）、Y2（2028-01-12～2029-01-09）、Y3（2029-01-10～2030-01-08） | [Windows 10 Enterprise LTSC 2021](https://learn.microsoft.com/en-us/lifecycle/products/windows-10-enterprise-ltsc-2021) | 2026-12-27 |
| Windows 10 IoT Enterprise LTSC 2021 | 2021-11-16 | 2027-01-13 | 2032-01-14 | 採 Fixed Lifecycle | [Windows 10 IoT Enterprise LTSC 2021](https://learn.microsoft.com/en-us/lifecycle/products/windows-10-iot-enterprise-ltsc-2021) | 2026-12-27 |
| Windows 11 Home and Pro — 23H2 | 2023-10-31 | 2025-11-12 | — | 已結束支援 | [Windows 11 Home and Pro](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro) | 2026-12-27 |
| Windows 11 Home and Pro — 24H2 | 2024-10-01 | 2026-10-14 | — | 已結束支援（亦為 SE 版最後支援版本） | [Windows 11 Home and Pro](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro) | 2026-12-27 |
| Windows 11 Home and Pro — 25H2 | 2025-09-30 | 2027-10-13 | — | 支援中 | [Windows 11 Home and Pro](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro) | 2026-12-27 |
| Windows 11 Home and Pro — 26H1 | 2026-02-10 | 2028-03-15 | — | 支援中 | [Windows 11 Home and Pro](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro) | 2026-12-27 |
| Windows 11 Home and Pro — 26H2 | 2026-09-29 | 2028-10-10 | — | 支援中 | [Windows 11 Home and Pro](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro) | 2026-12-27 |
| Windows 11 Enterprise and Education — 23H2 | 2023-10-31 | 2026-11-11 | — | 已結束支援 | [Windows 11 Enterprise and Education](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-enterprise-and-education) | 2026-12-27 |
| Windows 11 Enterprise and Education — 24H2 | 2024-10-01 | 2027-10-13 | — | 支援中 | [Windows 11 Enterprise and Education](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-enterprise-and-education) | 2026-12-27 |
| Windows 11 Enterprise and Education — 25H2 | 2025-09-30 | 2028-10-11 | — | 支援中 | [Windows 11 Enterprise and Education](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-enterprise-and-education) | 2026-12-27 |
| Windows 11 Enterprise and Education — 26H1 | 2026-02-10 | 2029-03-14 | — | 支援中 | [Windows 11 Enterprise and Education](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-enterprise-and-education) | 2026-12-27 |
| Windows 11 Enterprise and Education — 26H2 | 2026-09-29 | 2029-10-09 | — | 支援中 | [Windows 11 Enterprise and Education](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-enterprise-and-education) | 2026-12-27 |
| Windows 11 Enterprise LTSC 2024 | 2024-10-01 | 2029-10-10 | — | 採 Fixed Lifecycle（官方頁僅列主流結束日） | [Windows 11 Enterprise LTSC 2024](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-enterprise-ltsc-2024) | 2026-12-27 |
| Windows 11 IoT Enterprise LTSC 2024 | 2024-10-01 | 2029-10-10 | 2034-10-11 | 採 Fixed Lifecycle | [Windows 11 IoT Enterprise LTSC 2024](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-iot-enterprise-ltsc-2024) | 2026-12-27 |

註：Windows 11 Home／Pro 的 21H2（2023-10-11 結束）、22H2（2024-10-09 結束）及 Windows 11 Enterprise／Education 的 21H2（2024-10-09 結束）、22H2（2025-10-15 結束）均已停止支援；Windows 10 Home／Pro 的 1507～21H2 亦已結束。

### 伺服器版（Windows Server，LTSC）

| 作業系統與版本 | 發行日期 | 主流支援結束日 | 延伸支援結束日 | 付費 ESU 與備註 | 官方來源 | 查證日期 |
|---|---|---|---|---|---|---|
| Windows Server 2016 | 2016-10-15 | 2022-01-12 | 2027-01-13 | 表格列 ESU Y1（2027-01-13～2028-01-11）、Y2（2028-01-12～2029-01-09）、Y3（2029-01-10～2030-01-08） | [Windows Server 2016](https://learn.microsoft.com/en-us/lifecycle/products/windows-server-2016) | 2026-12-27 |
| Windows Server 2019 | 2018-11-13 | 2024-01-10 | 2029-01-10 | — | [Windows Server 2019](https://learn.microsoft.com/en-us/lifecycle/products/windows-server-2019) | 2026-12-27 |
| Windows Server 2022 | 2021-08-18 | 2026-10-14 | 2031-10-15 | 延伸支援中 | [Windows Server 2022](https://learn.microsoft.com/en-us/lifecycle/products/windows-server-2022) | 2026-12-27 |
| Windows Server 2025 | 2024-11-01 | 2029-11-14 | 2034-11-15 | 主流支援中 | [Windows Server 2025](https://learn.microsoft.com/en-us/lifecycle/products/windows-server-2025) | 2026-12-27 |

註：[Microsoft ESU FAQ](https://learn.microsoft.com/en-us/lifecycle/faq/extended-security-updates) 內文「General questions for Windows Server 2016 ESUs」一段出現 `January 12, 2026`，與同頁頂部總表（`January 12, 2027`）及產品頁（`Jan 13, 2027` PT）不一致，列在下方〈還沒確認的〉。

## 還沒確認的

- **Node.js 26 分支專屬的 `BUILDING.md`**：本次無法直接讀取 `nodejs/node` 的 `v26.x` 或 `v26.15.1` 標籤下的 `BUILDING.md`，只能看到 `main` 分支（已於 2026-12 移除 Windows 10 與 Server 2016、對應 Node.js 27 Alpha）。Node.js 26 LTS 官方是否仍將 Windows 10／Server 2016 列為 Tier 1，需直接開啟 `v26.x` 的 `BUILDING.md` 核對。
- **PostgreSQL 19 的 EDB Windows 安裝程式平台支援表**：`postgresql.org/download/windows/` 目前僅列至 PostgreSQL 18，尚未更新 19。
- **Chrome 對 Windows Server 2025 的支援狀態**：官方支援時間表只列至 Windows Server 2022，未明列 Server 2025。
- **健保署讀卡機控制軟體 6.0**：安裝手冊只寫「建議使用 Windows 10 Version 1607+」，未載明 2026-05-25 改版為 .NET 10.0 後是否仍能在 Windows 10 22H2（非 LTSC）或 Windows 11 26H2 上安裝運作；`.NET 10.0` 的 `supported-os.md`（更新至 2026-09-28）亦尚未列入 Windows 11 26H2。
- **Microsoft ESU FAQ 的 Server 2016 日期文字不一致**：產品頁與 FAQ 總表皆寫 2027 年 1 月，FAQ 問答段寫 `January 12, 2026`。
