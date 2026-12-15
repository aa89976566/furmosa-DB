# Claude 前置審查 briefing（去識別）

## 本輪範圍

階段 02 的最小離線任務：為 LINE 唯讀 identity snapshot 定義 adapter，僅接受 channel-scoped subject digest，並驗證好友／封鎖／刪除狀態、綁定世代、分頁完結、revision receipt 與舊 subject 撤銷。

## 已有證據

- 共用匿名 extractor 合約 PR #774：7 項新測試與 559 項會員離線回歸通過。
- Shopify adapter PR #775：6 項新測試與 565 項會員離線回歸通過。
- HQ adapter PR #776：6 項新測試與 571 項會員離線回歸通過；Vercel Preview Ready。
- 共用工作樹另有 LINE 購物車修改，本輪只在隔離 scratch 與新分支工作。

## 安全邊界

- 僅用合成 SHA-256 digest，不含 LINE user ID、display name、電話、聊天文字、webhook payload 或正式會員資料。
- 不查正式 LINE、不修改聊天／LIFF／預約／HQ、不產生 digest、不改 schema、不 migration、不部署。
- blocked／unfollowed 只描述關係狀態，不自行推論本人驗證；revoked／never_bound 不得保留跨系統 links。
- Claude 僅做唯讀第二意見；無法使用時標記 `CLAUDE_BLOCKED`，保留 briefing hash，完成可回滾測試小任務。

## 請逐題回答並標註高／中／低信心

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？

