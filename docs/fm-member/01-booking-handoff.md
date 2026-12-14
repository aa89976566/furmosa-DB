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

## 12/14 里斯本 03 時輪｜01 HQ 與聊天新戶

基底 fcfdad6，已含 89898d1。兩分支與 DB main 的 AGENTS 一致，主題 main 查無根目錄 AGENTS。#763 仍在 7e41587，工作流程成功不代表週優惠已驗收。#756 同時碰 register-from-chat.ts，本輪未改該檔，改在聊天與 LIFF 共用建檔層處理。MIN-9 保持補給排程與免運權責。

- HQ 客戶表單改為只讀綁定狀態，不將原始 LINE ID 傳給編輯表單。客戶、訂單快速新增與換罐櫃台只能建立未綁會員。聯絡暱稱不視為認證。一般修改不寫 LINE、原合作店家或未呈現的品種。
- 已驗證來源的 LINE 新建在 Serializable 交易中檢查既有 LINE 或電話，涵蓋台灣手機及 +886 常見格式。同交易取會員編號並新建，衝突或查核失敗不認領、不合併、不回傳舊會員資料。手機僅作拒絕依據。重送拒絕重建，不保證重播成功回應。
- Node 24，九份測試 49 過（含新增 lib/customers/__tests__/line-signup.test.ts 五項）。另六項臨時模擬皆過，含實際 HQ action、共用建檔和重試。首次缺相依檔，補齊並隔離門市、通知後重跑 55 過、0 敗。臨時用記憶體 SQLite 及相容函式驗證查詢條件，無真人或正式會員。具備完整相依時用 node --import tsx --test lib/customers/__tests__/line-signup.test.ts 重測新增案例。
- 尚未驗證完整型別、CI、PostgreSQL 並行與正規化查詢效能、歷史特殊電話格式、跨入口同時新增、建檔後換罐服務失敗復原、舊 session 撤銷。後續整合 #756 時須確認外層錯誤處理，不得把內部錯誤回傳聊天。回滾僅撤回本輪隔離提交，不需資料庫變更。

### W1 唯讀核對與交棒

重新讀取 Shopify 上架規格 288、折扣 21（有效 12）、五包九折集合商品 24。依規格 ID 對 HQ ProductPriceTier，204 唯一、84 缺、0 多筆。唯一中 159 為規格和主檔皆 active。未篩狀態前，正單位成本同值 58、衝突 10、缺失或非正值等 136；同值不等於供應商已核。薇樂 2026/01/05 報價解析 33 條碼，上架 SUISA 17 規格均與其底價相等，全部排除。建檔任務範圍含草稿，不直接套其規格數。未公開進價，未建立折扣或發布選品。

下一輪優先接 feat/fm-member-weekly-plan 的 eda43f5，實作唯讀轉換與模擬測試。重新核對當期資料、規格單位、品牌條件、共庫、活動排除、上週輪休與銷量。未核不推薦。再回 01 檢查換罐 auth-customer 舊 session、會員卡讀取競態及換罐服務重試。無部署，勿改 #756、#763 或 MIN-9 的並行檔案。
