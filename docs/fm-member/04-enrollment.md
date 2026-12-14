# 04｜驗證中斷續辦與返回原操作

2026/12/14。接會員 1b385ad、W2 02cf004。DB main 6bff6da，兩條隔離分支與主線 AGENTS.md 一致。主題 6f6e523 未取得根 AGENTS.md，#6、#11 無可見 workflow。#763 7e41587 CI 成功但仍有原價加入。未改 #764–766 或 MIN-9。

## 範圍與介面

- 官網 snippets/cart-products.liquid 使用 routes.account_login_url。LINE handle-event.ts、member-context.ts、line-signup.ts 及換罐 line-session.ts 各有既有判斷。部分讀取失敗會退回 guest，正式入口不得將此當作可新開戶的證據。
- enrollment.mjs 只接受合成、已由模擬伺服器查核的狀態。binding-ledger.mjs 新增 matches，比對店鋪、HQ 會員、Shopify 顧客、LINE 主體和版本。只有已確認對照的本人可續辦。單店單 LINE provider，沒有真實驗證、發信、建帳、購買、付款、報名或換罐。
- 同一工作階段、通路、LINE 主體、原操作與參照只保留一個未過期流程。中斷續辦不展延截止。不同視窗可以分別返回購物車、換罐、活動或會員中心。只輸出導航目的與伺服器參照。正式端必須再確認參照屬於當前本人，不能執行原操作、使用任意 URL 或自動核銷。
- 官網既有會員以 Shopify 驗證狀態返回，無須綁 LINE。已有有效 LINE 關聯的會員不重複入會。僅對已確認 HQ 與 Shopify 對照、尚未綁 LINE 的本人，先驗 Shopify，再取得單獨的綁定同意，最後驗官方帳號連結事件與一次性隨機值。隨機值只供內部模擬轉交，不得回傳給顧客或寫入日誌。行銷輸入不參與授權，未實作訂閱寫入。
- 查詢不完整回 retry。已判定衝突回 review。訪客、新客、只有換罐紀錄者分流，不自動開戶。取消、逾期、版本變更、跨店或錯誤回呼不得返回。完成後重送不重複綁定。兩個視窗同時綁定時，第一個成功的流程使另一筆舊驗證失效。
- 介面參考 [Shopify 顧客帳號](https://help.shopify.com/en/manual/customers/customer-accounts) 與 [LINE 官方帳號連結](https://developers.line.biz/en/docs/messaging-api/linking-accounts/)。尚未驗目標店鋪帳號模式、跨裝置交接、LINE webhook 簽驗與正式回呼。不能從前端直接採用 verified、lookup、session 或時間欄位。

## 驗收及回復

Node 24.24 通過 node --check 與 node --test docs/fm-member/enrollment.test.mjs docs/fm-member/binding-ledger.test.mjs docs/fm-member/order-*.test.mjs。新增 31，既有 66，共 97 過、0 敗、0 跳過。實際 UI、正式資料庫並行及重啟後跨節點續辦未驗。只用記憶體，重啟需重新驗證。回復僅撤銷本次提交。

## 唯讀複核與下一步

直接查當期 Shopify 上架 126 款共 286 規格、有效折扣 15。HQ 唯一對應 203、缺 83、重複 0。比對薇樂 2026/01/05 報價 33 條碼，SUISA 上架 17 規格現售均等於底價，維持排除。未完整重算選品或核准折扣。

下輪交替 W2，先測會員換綁後，多筆待付清單與原操作參照能否在同一已驗證版本下安全接回。另驗手機短碼。再回 04 模擬新客、換罐舊客的獨立本人驗證與重複建立保護，補 03 歷史恢復後重新驗證。行銷撤銷、個資告知、刪除申請及 05 匿名原單交叉核對仍待處理。
