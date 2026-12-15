# FURMOSA 會員整合第 03 階段｜匿名提案 manifest 審查 briefing

## 本輪目標

承接上一輪資料庫變更前安全閘門，新增純離線 manifest 組裝器。它只接受 HQ、Shopify、LINE、換罐四個來源的匿名、唯讀、完整、未過期「收據」，不接受逐筆資料；再產生供人工審查的唯一關聯提案。

## 既有證據

- PR #779 的 schema 影響閘門已通過 9 項新增測試與 561 項會員隔離回歸。
- 02 階段 extractor 已把逐筆輸入限制為匿名 digest，並分別保存來源 revision 與完成狀態。
- 本輪不複製 extractor、不讀真實資料、不產生 DDL。
- Shopify theme main 無 AGENTS.md；既有草稿 PR 與本輪無檔案重疊。

## 預計最小任務

- 新增 `docs/fm-member/03-binding-schema-proposal-manifest.mjs` 與測試。
- 收據必須涵蓋四來源各一次、完整、匿名、唯讀、無錯誤、scope/revision 為 digest、時間未來且未過期。
- 收據不得帶 records、email、phone、name 等逐筆或個資欄位。
- 人工核准預設空白；資料完整也只能得到 `APPROVALS_INCOMPLETE`。
- 結果不輸出 scope/revision digest、逐筆資料或其他內部識別。

## 安全邊界

- 僅合成資料；不含個資、秘密、正式會員／訂單與內部成本。
- 不改 `schema.prisma`，不建立或執行 migration。
- 不部署、不合併、不寫正式環境。

## Claude 前置審查問題（待補審）

1. 收據到提案 manifest 最可能遺漏哪些身分、權限或資料一致性風險？請逐項標註信心。
2. 最小可驗證、可回滾的實作與必要負向測試為何？
3. 哪些收據或核准假設必須拒絕、改唯讀或等待人工？

CLAUDE_BLOCKED：環境沒有可用的 Claude Code 或已授權 Claude 雲端能力，本檔保留供後續補審。

## 後置審查上下文（待補審）

### 最終差異摘要

- 新增純函式 `createBindingSchemaProposalManifest`，只接受四來源各一次的匿名唯讀收據。
- 收據採 exact-field 驗證，拒絕逐筆 records、聯絡欄位、額外欄位、畸形 digest、未完成或過期證據。
- 時效截止不含；未來時間、剛好到期與過期收據都拒絕。
- 人工核准只允許 data-owner、security、oms，拒絕未知、重複或非文字證據。
- 即使四來源完整，預設仍因人工核准未完成而 blocked；三方核准齊備也只進人工 schema 審查，不授權異動。
- 輸出只留來源總數與匿名筆數，不回傳 scope/revision digest 或逐筆識別。

### 實際測試

- 新增 manifest 測試：11/11 通過。
- 02 extractor、會員隔離回歸、03 閘門與 manifest 合計：607/607 通過。
- 自我覆核新增「夾帶未知核准物件」與「頂層額外資料」兩項失敗測試後修正。

### 未驗證

- 未連接真實資料庫或四個正式來源。
- 未產生或執行 DDL、migration。
- Claude 前置與後置審查均待能力恢復後補做。
- 分支更新後的 Vercel CI 待 GitHub 重新回報。

### Claude 後置審查問題（待補審）

1. 收據 exact-field 與匿名輸出是否仍可能錯放行身分、權限或資料一致性風險？
2. 哪些必要回歸、時效邊界或核准證據負向測試仍遺漏？
3. 不授權 schema 異動與回滾邊界是否足夠明確？
