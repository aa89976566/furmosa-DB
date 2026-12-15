# Claude 前置審查 briefing：Stage 03 匿名提案組合

- 建立時間：2026-12-15T21:27:16Z
- 狀態：`CLAUDE_BLOCKED`（環境沒有可執行的 `claude`；本檔待能力恢復後優先補審）
- 範圍：純函式與合成資料，不含正式會員、訂單、個資、秘密、成本或供應商文件

## 已有證據

- Stage 02→03 橋接器只在四來源匿名 snapshot 與精確唯讀 audit evidence 都有效時，產生四份不可變收據。
- Stage 03 manifest 只接受四來源各一次、匿名、唯讀、完整、未過期的收據。
- 既有 manifest 即使收據完整，沒有 data-owner、security、OMS 三方人工核准仍保持 blocked。
- 即使核准完整，也只進入人工 schema 審查，`schemaMutationAuthorized` 固定為 false。
- 兩組既有模組與測試共 24／24 通過。

## 本輪擬議最小任務

新增一個獨立組合函式與合成測試，把 snapshot＋audit evidence 依序送入既有收據橋接器與 manifest。組合入口不接受 approvals，固定以空核准清單建立「待人工核准」結果；並要求 evaluatedAt 不早於 snapshot asOf，避免用未來 snapshot 產生已評估的提案。

## 請逐題審查

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？請引用上述證據並標註高／中／低信心。
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？請指出移除哪個檢查會讓哪個測試失敗，並標註信心。
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？請特別檢查 approvals 注入、時間倒置、自動合併及 schema 異動，並標註信心。

## 決策邊界

- 採納：只組合既有模組，不複製其驗證規則。
- 採納：入口不接受人工核准資料；本輪結果必須停在 `APPROVALS_INCOMPLETE`。
- 採納：evaluatedAt 必須大於等於 snapshot asOf。
- 拒絕：自動推定核准、產生 DDL、修改 schema、migration、正式資料或部署。
- 待查：人工核准的正式流程與正式 audit evidence 來源，均不屬本輪。

## 安全邊界

- 不修改 `schema.prisma`，不建立或執行 migration。
- 不連線 HQ、Shopify、LINE、換罐正式資料。
- 不部署、不合併、不發送訊息、驗證碼或通知。
- Claude 僅做第二意見，不可自行修改工作樹或擴大權限。
