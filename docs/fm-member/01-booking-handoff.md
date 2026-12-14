# 會員整合 01｜公開預約與 LINE 帳號核對

2026-12-14，隔離分支 feat/fm-member-01-chat-binding。延續 abe04e9 聊天文字拒絕流程。基準 DB main f42f358，theme main 6f6e523。原狀檢查時分支無 PR，未改 #756、#763、官網 #6 或正式環境。

## 本輪變更

- 公開預約以 app/book/actions.ts 已驗證的 LINE subject 查詢。本人已綁定且電話完整相符才沿用同一位既有會員，未綁、僅尾碼相符、其他人持有或多人持有時停止。移除會解除其他人關聯的舊寫入器。
- 沒有任何候選且帳號未被持有時保留新客建檔。未攜帶登入憑證時保留既有訪客預約流程，不能改寫既有 LINE 或寵物主檔。預約資料不作身分驗證證據。
- 會員查找、號碼分配及公開預約寫入改在同一 Serializable 交易中。共用 LINE 查詢最多讀兩筆，重複時拒絕，不當成新訪客。
- 商家預約維持既有操作。未改資料結構、正式資料或通知設定。

## 驗收

Node 24 隔離執行 booking-owner、customer-match、booking、member-chat-binding、member-context 五份測試，22 過、0 失敗。使用原始 TS，載入器解析路徑並封鎖 DB、門市和通知。另用模擬查詢做 2 項臨時檢查，重複拒絕及換綁後舊帳號查無資料皆通過。無真人、無實際換綁。

具備隔離環境與相依套件後可重跑 node --import tsx --test lib/booking/__tests__/{booking-owner,booking,customer-match}.test.ts lib/line/__tests__/{member-chat-binding,member-context}.test.ts
未驗證完整 TypeScript、資料庫並行、完整 CI、跨工作階段撤銷。重試只驗證會員關聯，不代表訂單或預約本身去重。電話格式差異可能造成候選缺漏，不能當成本人證明。

## 下一輪

1. 優先查 lib/line/liff-customer.ts 的既有會員寫入。現有查後更新仍可能在並行換綁時清除其他人的 LINE 並復原舊綁定。改為交易內重查唯一持有人及有條件更新，補身分過期與合法重試。公開錯誤不得顯示內部訊息。
2. 核對 lib/line/register-from-chat.ts、lib/customers/create-customer.ts 與 HQ app/(main)/customers/actions.ts 表單直寫欄位。保留一般資料修改，不可因缺值清空原綁定。
3. 核對換罐 lib/refill/auth-customer.ts 與會員卡的舊 session、訪客預約及已綁電話格式，驗證拒絕時不建立錯誤會員、不讀取點數或其他人資料。不可自動合併。
