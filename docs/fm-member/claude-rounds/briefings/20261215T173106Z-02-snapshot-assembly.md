# Claude 前置審查 briefing（去識別）

## 本輪範圍

階段 02 的最小離線任務：把 HQ、Shopify、LINE、換罐四份已正規化且匿名的 identity batch 組成同一份查核 snapshot。只做跨來源完整性、revision、擷取時間窗、缺漏原因與資料列邊界驗證；不連正式來源。

## 已有證據

- 共用匿名 extractor 合約位於草稿 PR #774，7 項合成測試與 Vercel Preview 已通過。
- Shopify、HQ、LINE、換罐 adapters 分別位於草稿 PR #775–#778，皆為 open、draft、mergeable，Vercel Preview 成功。
- 匿名風險分類器位於草稿 PR #773；本輪只產生它所需的 snapshot，不重寫分類器。

## 擬定合約

- 四個來源必須各出現一次；缺漏、重複或未知來源整批拒絕。
- 每批 revision 必須與本次查核 receipt 完全一致。
- 每批 capturedAt 必須落在 receipt 明定的起訖範圍。
- record 僅接受 SHA-256 digest 或 null，來源須與 batch 一致，不接受額外欄位。
- own stable key 缺漏數必須與四種允許原因碼的匿名計數相符。
- 輸出為 detached snapshot，不產生 merge candidate、不回傳缺漏 digest、不改任何資料。

## 安全邊界

- 僅使用合成 SHA-256 digest；不含姓名、電話、Email、會員編號、LINE／Shopify raw ID、店名、毛孩名或訂單資料。
- 不查正式 HQ、Shopify、LINE、換罐；不產生 digest、不改 schema、不 migration、不部署。
- 不以手機、會員編號、姓名或任何歷史關聯認人；不自動合併、回填、換綁或授權。
- Claude 僅做唯讀第二意見；無法使用時標記 `CLAUDE_BLOCKED`，保留 briefing hash，仍完成可回滾的離線測試小任務。

## 請逐題回答並標註高／中／低信心

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？

## Claude 狀態

- `CLAUDE_BLOCKED`：此雲端環境沒有 `claude` 指令，未送出任何內容，也未假裝取得 Claude 回覆。
