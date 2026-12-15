# Claude 前置審查 briefing（去識別）

## 本輪範圍

階段 02 的最小離線任務：定義四系統匿名識別 extractor 輸入合約，涵蓋 stable ID 權威來源、分頁完整性、來源 revision、缺漏原因碼與 fail-closed 行為。

## 安全邊界

- 僅用合成 SHA-256 digest，不含姓名、電話、Email、會員／訂單明碼。
- 不連正式資料、不新增 digest 金鑰、不修改 schema、不 migration、不部署。
- 不自動合併、不輸出候選配對、不改會員權益或商業規則。
- Claude 僅做唯讀第二意見；無法使用時標記 `CLAUDE_BLOCKED`，仍完成可回滾的離線測試小任務。

## 擬定合約

- 系統：HQ、Shopify、LINE、換罐。
- 每批次必須 complete、errorFree、anonymous、access=granted。
- revision 與 capturedAt 必填。
- 分頁必須 terminal、未 truncated、未 repeated cursor，row count 與實際資料一致。
- stable ID 與 record ID 僅接受 SHA-256 digest。
- own stable ID 缺漏時必須附 `source_null`、`source_field_absent`、`not_retained` 或 `not_applicable`。
- raw ID、額外 PII 欄位、未知來源、重複 record、矛盾缺漏原因一律拒絕。

## 請逐題回答並標註高／中／低信心

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？

