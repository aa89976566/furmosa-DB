# W1 來源版本綁定｜Claude 後置審查 briefing

## 最終 diff 摘要

- 新增 `weekly-source-revision.ts` 純函式。
- 只接受 Shopify、HQ、supplier 各一份 receipt；不自動合併缺漏或重複來源。
- receipt 必須是唯讀、已驗證，且 revision、活動週與 scope 全部符合伺服器預期。
- 任一條件不符回傳 `null`，不改資料、不執行推薦試算，也不產生對外內容。
- 新增 6 個測試，涵蓋正常綁定、缺漏／重複、混版、跨週／跨 scope、非唯讀／未驗證／格式錯誤，以及伺服器預期值錯誤。

## 實際測試

- RED：目標測試因模組不存在失敗，確認測試能偵測缺少邊界。
- GREEN：目標 6／6 通過。
- 相關 W1 選品、來源稽核與 stage gate：26／26 通過。
- `npm run typecheck`：通過。
- `npm test`：2,439 通過、0 失敗、9 跳過。
- `git diff --check`：通過。
- 額外 storefront runner：5 通過、1 個既有 TypeScript ESM 匯入相容性失敗；測試所稱 `approved` 匯出實際存在，本輪未改該 fixture 或 storefront 程式，不宣稱此額外集合通過。

## 未驗證

- 未連正式 Shopify、HQ 或供應商資料；只用虛構 receipt。
- 尚未把 binder 接上任何正式載入器或 API；下一輪只能在確認呼叫端不與 PR #769、#792 重疊後另行接線。
- 未修改或發布 Theme、折扣、庫存、會員、訂單或點數。
- 遠端 CI 必須在 draft PR 建立後另查。

## 請 Claude 尋找

1. 是否仍可能把不同 shop、週期或版本的三份證據混用？
2. 是否缺少必要的反例，或目前條件可能誤擋合法 snapshot？
3. 是否有資料外洩、前端可偽造、回歸或回滾缺口？

請逐項標註高／中／低信心，只依以上 diff 與測試證據，不擴大權限。

## Claude 狀態與決策

`CLAUDE_BLOCKED`：本輪雲端環境沒有可用的 Claude Code 非互動命令或其他已授權 Claude 工具。

- 採納：依既有 AGENTS、安全邊界與 TDD，僅完成純函式和虛構測試。
- 拒絕：未自行猜測來源時效、成本或品牌商業規則；未接正式資料與發布流程。
- 待查：Claude 恢復後，先補審本輪 briefing 與 diff，再評估是否接入可信載入器。
