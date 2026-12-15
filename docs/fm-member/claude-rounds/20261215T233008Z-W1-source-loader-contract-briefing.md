# Claude 前置審查 briefing（去識別）

## 本輪範圍

- 階段：W1 Shopify／HQ／供應商已核資料唯讀轉換。
- parent：`feat/fm-member-w1-source-revision-binding`。
- 只建立非正式、合成資料可測的來源載入契約；不連正式服務。
- 不改 schema、migration、正式會員／訂單／折扣／點數、MIN-9、環境、權限或部署。

## 已有證據

- `bindVerifiedWeeklySources` 已要求 Shopify、HQ、供應商各一份 receipt。
- receipt 的 revision、台灣活動週起點、shop scope、唯讀及已驗證狀態必須完全符合可信 server expectation。
- 缺漏、重複、混版、畸形或不一致一律回傳 `null`。
- `auditWeeklySources` 已處理 variant ID 唯一對應、規格、單包成本、庫存、共庫、活動排除、SUISA 底價及輪休；本輪不得重做商業判定。

## 擬議最小任務

先寫測試，再新增一個純伺服器端 adapter：每個來源 loader 恰好讀一次，將 Shopify 商品／活動、HQ tiers、供應商 terms 組成 `WeeklySources`。任一 loader 失敗、回傳錯誤來源身分、缺值或 receipt 不符合 expectation 時 fail closed；不重試、不自動合併、不產生推薦。

## 請逐題回答並標註高／中／低信心

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？請引用上述具體證據。
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？

另請指出是否需要阻止：來源 loader 對調、局部成功、例外後重試、呼叫端傳入金額／核准旗標、或讀取期間 revision 改變。不得提供秘密、正式資料或擴大權限的方案。

## 能力狀態

`CLAUDE_BLOCKED`：本雲端環境找不到 `claude` 指令，也沒有其他已授權 Claude 工具。此 briefing 保存供能力恢復後優先補審；本輪只能進行上述可獨立驗證、可回滾的低風險工作。
