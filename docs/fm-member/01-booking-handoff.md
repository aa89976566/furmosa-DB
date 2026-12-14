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

## 12/14 接續｜LIFF 既有會員寫入

已完成上述第一項的既有會員資料與補店家寫入。兩條路徑在 Serializable 交易中重查唯一持有人，條件更新核對主鍵與 LINE，禁止改綁或清除別人帳號。註冊錯誤改為安全訊息，保留登入逾期提示。原有可選資料在未填時保留。

Node 24 隔離執行七份會員、預約及聊天測試共 42 過，含 current-owner 及 liff-register-minimal-fields。另以模擬依賴直接呼叫兩個入口，測試登入逾期、六次持有人衝突、兩次條件更新落空、三次合法呼叫。沒有正式讀寫或通知。未測真實 DB 並行、完整 CI、新會員並行建檔、舊 session 撤銷及會員卡查詢競態。合法重試需另測換罐服務本身冪等。
下次會員工作先接 HQ 編輯與聊天開戶，檢查 app/(main)/customers/actions.ts 直接接受 LINE 欄位及缺值清空。跨線另讀 feat/fm-member-weekly-plan 分支 W1 最新交接；不要重建已完成項。
