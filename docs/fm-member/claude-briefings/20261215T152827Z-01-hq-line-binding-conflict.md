# Claude briefing｜01 HQ LINE 綁定衝突

## 範圍

- 基準：`d35e7dbb477c2f5d5e227bd27919dd00ee348d54`。
- 只處理 HQ 顧客編輯的 LINE user ID 寫入。
- 既有會員若輸入已屬於另一會員的 LINE user ID，必須拒絕且不得執行任何顧客更新。
- HQ 一般編輯沒有本人驗證證據，因此不得新增、解除或更換 LINE 綁定；只允許原值不變。
- 合法更新不得修改購買、點數、換罐、毛孩、活動或其他會員權益。
- 不改 schema、migration、正式資料、部署、環境或權限。

## 已知證據

- HQ 表單可直接提交 `lineUserId`。
- `updateCustomerRecord` 目前直接執行 `customer.update`，未先檢查另一會員是否已使用相同 LINE user ID。
- `Customer.lineUserId` 現況只有 index，沒有 unique constraint；本輪禁止修改 schema。
- 同一工作區另有 LINE 購物車變更，本輪使用獨立 worktree 且不碰相關檔案。

## 請逐題回答並標註信心

1. 目前方案最可能遺漏的身分、權限或資料一致性風險是什麼？
2. 最小、可驗證、可回滾的修正與必要測試是什麼？
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？

## 預定驗證

- 重複 LINE user ID：拒絕，`customer.update` 呼叫次數為 0。
- 原會員保留原 LINE user ID：允許。
- 未綁定會員保持未綁定：允許，且不做衝突查詢。
- 新增、清空或更換 LINE user ID：在此 HQ 一般編輯入口拒絕，改走本人驗證流程。
- 並行序列化衝突：提供可重試錯誤，不回傳成功。
- 型別檢查與顧客模組相關測試。

## 能力狀態

- `CLAUDE_BLOCKED`：此環境沒有 `claude` 指令，尚未送出 briefing；待能力恢復後補審。
