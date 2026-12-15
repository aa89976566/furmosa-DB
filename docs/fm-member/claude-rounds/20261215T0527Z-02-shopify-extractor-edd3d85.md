# 匠寵會員整合交接｜02 Shopify 唯讀身分 extractor

- 時間（UTC）：2026-12-15T05:27Z
- 階段：02 HQ／Shopify／LINE／換罐識別盤點
- 分支：`feat/fm-member-02-shopify-extractor`
- Parent：`6e2727c773991dd32a7341423360354a220dd5f2`
- 實作 commit：`edd3d85b64c4014a48521fce624f87c209854513`
- Draft PR：[#775](https://github.com/aa89976566/furmosa-DB/pull/775)
- Base：`feat/fm-member-02-extractor-contract`（PR #774）
- 正式資料／部署：未觸碰；不得合併

## 狀態恢復

- 已重新讀取 root `AGENTS.md`、Claude gated workflow 與上一輪繁中交接。
- PR #774 與 #773 皆為 Draft、可合併，Vercel Preview 已 Ready。
- PR #769 正在處理 LINE 購物，本輪未修改 LINE、W2、補給、免運或 MIN-9 檔案。
- 共用本機工作樹仍屬另一輪 LINE 變更，本輪只在隔離 scratch 與雲端新分支工作。
- Shopify theme root 未找到 `AGENTS.md`，因此未推測或新增規則。

## 本輪小任務

在共用匿名 extractor 合約上新增 Shopify-only adapter，以合成 fixtures 驗證 shop scope、customer state、guest checkout、bulk／cursor 完結與 revision receipt。此 adapter 不呼叫 Shopify API，也不將聯絡欄位視為身分證據。

## 實際產出

- `docs/fm-member/shopify-identity-extractor.mjs`
  - receipt、record 與 customer key 僅接受 SHA-256 digest。
  - receipt 與每筆 record 必須符合相同 shop scope。
  - registered customer、guest checkout、欄位缺漏、source null、not retained 分開映射。
  - bulk／cursor 皆須 terminal、未 truncated、無 repeated cursor、正整數頁數。
  - receipt 必須 completed，recordCount 與本批 identity records 完全一致。
  - 呼叫共用 extractor 合約回傳 detached normalized records；不暴露 shop scope。
- `docs/fm-member/shopify-identity-extractor.test.mjs`
  - 新增 6 項合成行為測試。
- `docs/fm-member/claude-rounds/briefings/20261215T0525Z-02-shopify-extractor.md`
  - 保存去識別的待補審上下文。

## TDD 與回歸證據

1. RED：
   - `node --test --test-name-pattern='normalizes registered, guest and missing' shopify-identity-extractor.test.mjs`
   - 0 pass／1 fail。
   - 預期失敗：`prepareShopifyIdentitySnapshot` 為 `undefined`。
2. GREEN：
   - `node --test shopify-identity-extractor.test.mjs`
   - 6 pass／0 fail。
3. 會員離線全套：
   - `node --test <既有隔離 suite>/*.test.mjs identity-extractor-contract.test.mjs shopify-identity-extractor.test.mjs`
   - 565 pass／0 fail／0 skipped。
   - 未連網或讀正式資料。

## Claude 狀態

- 能力：`CLAUDE_BLOCKED`
- 原因：本環境沒有 `claude` 指令，已授權工具清單也沒有 Claude／Anthropic 審查能力。
- 不宣稱已完成 Claude 前後置雙審。
- 去識別 briefing SHA-256：`3214891d380f63386ac0a9a410c685e9445a880ec5d7a5e29724fa68dc47c7ad`
- 待補審：Claude 恢復後先審 #774 與 #775 的 scope、guest state、bulk count 定義、565 項結果及回滾缺口。

## 決策紀錄

- 採納：Shopify customer identity 必須和 shop scope 一起驗證；同 customer 數字不可跨商店共用。
- 採納：guest checkout 只有來源明確標記時才是 `not_applicable`；一般 customer null 不推定 guest。
- 採納：Email、電話、姓名、訂單編號不可補 customer ID，也不可授權會員綁定。
- 採納：bulk receipt 的 recordCount 在此定義為「正規化後 identity record 數」，不是原始 JSONL 全物件數。
- 採納：adapter 僅接收已去識別資料，不負責產生 digest 或管理金鑰。
- 拒絕：不呼叫正式 Shopify、不回填現有 OMS intake、不修改 `schema.prisma`。
- 待查：真實 Shopify BulkOperation 與 cursor API 應如何建立 immutable revision receipt，需授權唯讀環境後另驗證。

## CI／未驗證

- PR #775 建立時 GitHub mergeability 與 Vercel Preview 尚在計算，不視為正式部署。
- 未驗證真實 Shopify API 權限、BulkOperation JSONL、cursor、shop domain 或 customer ID。
- 未驗證 digest 金鑰管理；本輪 fixtures 全為合成 digest。
- PR 不觸發正式資料、schema、migration、權限或通知。

## 回滾

- 關閉 PR #775，或回滾 `edd3d85b64c4014a48521fce624f87c209854513` 與本交接 commit。
- 未部署且未讀寫正式資料，無資料回復步驟。

## 下一個小任務

02 接續做「HQ 唯讀 extractor adapter 規格」：以 HQ customer primary record、會員編號顯示值與內部 stable key 分離、分頁完結、revision receipt、重複會員編號與缺漏原因碼做合成 fixtures；不得用手機、姓名或會員編號單獨授權綁定。若 HQ adapter 已被其他輪占用，改做 PR #775 與 #773 的純合成 pipeline 接合測試。

