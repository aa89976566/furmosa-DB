# Claude 前置審查 briefing（去識別）

## 本輪範圍

階段 02 的最小離線任務：為 Shopify 唯讀身分 snapshot 定義 adapter，將已去識別的 shop-scoped customer key、guest checkout、cursor／bulk 完結證據與 revision receipt 轉成共用 extractor 合約。

## 已有證據

- 共用匿名 extractor 合約已在 Draft PR #774，7 項新測試與 559 項會員離線回歸通過。
- PR #774 的 Vercel Preview 已 Ready；未連正式資料。
- 既有盤點顯示 Shopify snapshot 只有 customer count，訂單 intake 沒保留 customer ID，不能用 Email／電話補綁。

## 安全邊界

- 僅用合成 SHA-256 digest，不含商店網域、customer ID、姓名、電話、Email 或訂單明碼。
- 不呼叫 Shopify、不新增 digest 金鑰、不修改 schema、不 migration、不部署。
- 不把 guest checkout 當新會員，不以聯絡欄位補 customer ID，不產生合併候選。
- Claude 僅做唯讀第二意見；無法使用時標記 `CLAUDE_BLOCKED` 並完成可回滾測試小任務。

## 請逐題回答並標註高／中／低信心

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？

