# Claude 前置審查 briefing（去識別）

## 本輪範圍

Stage 03 唯讀相容性：把 Stage 02 已完成的四來源匿名 snapshot，轉成既有 Stage 03 proposal manifest 可接受的四份匿名收據。只新增獨立純函式與合成資料測試，不修改 snapshot 組裝器或既有 schema 提案檔。

## 已有證據

- PR #790 的 snapshot 僅接受 HQ、Shopify、LINE、換罐四來源、canonical SHA-256 revision 與匿名 digest records；Vercel Preview 成功。
- Stage 03 PR #779 的 manifest 收據欄位固定為 source、scopeDigest、revisionDigest、capturedAt、rowCount、complete、errorFree、anonymous、readOnly。
- snapshot 目前不保存 scope digest、各來源實際 capturedAt 或 readOnly 證據；橋接器不得自行捏造，必須由精確、去識別 audit evidence 提供並重新驗證。

## 擬定最小修改

- 新增 `createProposalReceiptsFromSnapshot(snapshot, evidence)` 純函式。
- `evidence` 僅接受四來源 scope digest、capturedAt 與 readOnly=true，拒絕額外欄位。
- 重新驗證 snapshot 頂層、revision、records 與來源；逐來源計算 rowCount。
- 輸出固定四份、固定順序、不可變收據；不得包含 records 或任何逐筆 digest。
- 畸形、可識別、缺漏、重複來源證據一律回傳 null。

## 安全邊界

- 僅使用合成 digest 與合成時間；不含個資、正式會員／訂單、成本或供應商文件。
- 不連 HQ、Shopify、LINE、換罐，不修改 schema.prisma，不 migration、不部署、不合併。
- 不自動合併、綁定、換綁、授權、移轉權益或產生人工核准。
- Claude 僅做唯讀第二意見；無法使用時標記 `CLAUDE_BLOCKED`，保留 briefing hash 後完成可回滾測試修正。

## 請逐題回答並標註高／中／低信心

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？

## Claude 狀態

- `CLAUDE_BLOCKED`：此雲端環境沒有 `claude` 指令；未送出任何內容，也未假裝取得 Claude 回覆。
