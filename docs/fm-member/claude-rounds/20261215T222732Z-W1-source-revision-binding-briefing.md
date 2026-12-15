# W1 來源版本綁定｜Claude 前置審查 briefing

## 本輪需求

在既有每週優惠唯讀來源稽核前，加入最小的來源證據版本綁定。Shopify 商品快照、HQ ProductPriceTier 快照與供應商已核條款必須各自符合伺服器預期版本，且三者的活動週、商店範圍一致；任一缺漏或混版時停止推薦試算。

## 已有證據

- `auditWeeklySources` 已按 Shopify variant ID 唯一對應，拒絕 HQ 缺漏／重複、成本衝突、未核報價、庫存、共庫、SUISA 底價與其他活動衝突。
- W1 stage gate 已要求 add、quantity、checkout、order 各自載入當階段可信快照。
- PR #769 只改 LINE 商店結帳／Flex 與 Theme 驗收文件，未修改本輪目標檔案。
- 本輪不接觸真人、正式資料、成本明細或未公開供應商文件；測試只用虛構資料。

## 擬議最小改動

1. 先新增純函式測試：三份 receipt 版本／週期／範圍皆符合 server expected 才呼叫既有 `auditWeeklySources`。
2. 任一 receipt 缺漏、型別錯誤、非唯讀、未驗證、版本不符、週期不符或範圍不符時回傳 `null`，且不得進入既有稽核。
3. 不修改 schema、migration、正式資料、折扣、庫存、部署或公開輸出。

## 請逐題回答並標註高／中／低信心

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？請引用上述證據，不給泛用建議。
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？

## 安全邊界

- receipt 與 expected 都只能由伺服器端可信載入器提供，不接受 LINE／LIFF／Shopify 前端表單值。
- SKU 不作唯一鍵；不自動合併；缺資料一律停止。
- 不把成本、供應商來源或內部稽核細節放進對外資料。
- Claude 僅做唯讀第二意見，不修改工作樹。

## Claude 狀態

`CLAUDE_BLOCKED`：本輪雲端環境找不到 `claude` 非互動命令，且沒有其他已授權 Claude 工具。此 briefing 留待下次 Claude 恢復後優先補審。
