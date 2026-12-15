# 匠寵會員整合交接｜02 匿名 extractor 輸入合約

- 時間（UTC）：2026-12-15T04:34Z
- 階段：02 HQ／Shopify／LINE／換罐識別盤點
- 分支：`feat/fm-member-02-extractor-contract`
- Parent：`476c372f0c0d81b80babe11069d06eb046c4d34b`
- 實作 commit：`8f5c7566dd6818dcd211afb8751b48d873946783`
- Draft PR：[#774](https://github.com/aa89976566/furmosa-DB/pull/774)
- 正式資料／部署：未觸碰；不得合併

## 狀態恢復

- 已重新讀取 root `AGENTS.md` 與 Claude gated workflow 規則。
- 上一輪 PR #773 仍為 Draft、可合併，Vercel Preview 已 Ready。
- PR #763 已關閉；本輪未修改 LINE 本週優惠、MIN-9、補給或免運檔案。
- 共用本機工作樹仍有另一輪 LINE 變更，本輪未進入或寫入該工作樹。
- 相關 Shopify theme 未發現可覆蓋本輪的 root `AGENTS.md`。

## 本輪小任務

承接 `02-identity-summary.md` 與 PR #773 的匿名分類器，新增 extractor 邊界合約，先驗證批次是否完整、匿名、已授權且可證明分頁完結，再交給後續匿名風險分類。本輪不連任何正式 adapter。

## 實際產出

- `docs/fm-member/identity-extractor-contract.mjs`
  - 定義四系統 stable ID 權威欄位與 scope。
  - 只接受 SHA-256 digest record／stable／cross-system keys。
  - 要求 complete、errorFree、anonymous、access=granted。
  - 驗證 revision、capturedAt、terminal、page count、row count、truncated 與 repeated cursor。
  - own stable ID 缺漏須明列四種低風險原因碼。
  - raw ID、額外 PII 欄位、未知來源、重複 record、矛盾缺漏或 own-field link 一律 fail closed。
  - 回傳 detached normalized records，不回傳 merge candidates。
- `docs/fm-member/identity-extractor-contract.test.mjs`
  - 新增 7 項合成行為測試。
- `docs/fm-member/claude-rounds/briefings/20261215T0431Z-02-extractor-contract.md`
  - 保存去識別的待補審上下文。

## TDD 與回歸證據

1. RED：
   - `node --test --test-name-pattern='maps each source stable identity' identity-extractor-contract.test.mjs`
   - 0 pass／1 fail。
   - 預期失敗：`prepareAnonymousIdentityBatch` 為 `undefined`。
2. GREEN：
   - `node --test identity-extractor-contract.test.mjs`
   - 7 pass／0 fail。
3. 會員離線全套：
   - `node --test <既有隔離 suite>/*.test.mjs identity-extractor-contract.test.mjs`
   - 559 pass／0 fail／0 skipped。
   - 套件為上一輪基準會員 suite（含 PR #773 合成分類器）加本輪 7 項測試；未連網或讀正式資料。

## Claude 狀態

- 能力：`CLAUDE_BLOCKED`
- 原因：本環境沒有 `claude` 指令，已授權工具清單也沒有 Claude／Anthropic 審查能力。
- 不宣稱已完成 Claude 前後置雙審。
- 去識別 briefing SHA-256：`6c553bccd8187d4f04a84e2f40235bde61982a6223d7d71e44fd9c82c3004bb4`
- 待補審：Claude 恢復後先審本輪 stable authority scope、分頁完結證明、原因碼與 559 項結果，再進行高判斷任務。

## 決策紀錄

- 採納：Shopify customer ID 必須 shop-scoped；LINE subject 必須 channel-scoped，避免跨租戶誤綁。
- 採納：權限不足、來源錯誤、分頁不完整是整批不可用，不可降級成單列缺漏。
- 採納：單列缺漏只允許 source null、欄位不存在、未保留、情境不適用四類。
- 採納：完整零筆 snapshot 仍是可信結果，但必須證明已讀完至少一頁。
- 拒絕：不接受姓名、電話、Email、會員編號明碼、raw LINE／Shopify ID 或 cursor token。
- 拒絕：不產生 digest、不輸出候選配對、不合併、不回填、不修改 `schema.prisma`。
- 待查：四個真實來源各自如何提供 immutable revision 與 pagination terminal 證據；只可在授權唯讀環境另行核對。

## CI／未驗證

- PR #774 建立時 GitHub mergeability 尚在計算；等待 Vercel Preview，不視為正式部署。
- 未查正式 HQ、Shopify、LINE、換罐資料；本輪結果全為合成資料。
- 未驗證 digest 金鑰管理、真實 API cursor 或來源 revision 生成方式。
- PR 不觸發正式資料、schema、migration、權限或通知。

## 回滾

- 關閉 PR #774，或回滾 `8f5c7566dd6818dcd211afb8751b48d873946783` 與本交接 commit。
- 未部署且未讀寫正式資料，無資料回復步驟。

## 下一個小任務

02 接續做「Shopify 唯讀 extractor adapter 規格」：以 shop-scoped customer ID、guest checkout 缺漏碼、bulk operation／cursor terminal 與 revision receipt 的合成 fixtures 驗證；不呼叫正式 Shopify、不產生 digest 金鑰。若該 adapter 與其他輪重疊，改做 HQ 唯讀 adapter 規格。

