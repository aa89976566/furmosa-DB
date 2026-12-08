# LINE 舊入口收斂清單

## 正式入口（保留）

- 線上購物
- 換罐計畫
- 會員中心
- 輸入序號
- 點數折價券
- 申請合作

上述入口由 `canonical-intents.ts`、Rich Menu 與聊天內備援選單共同定義。

## 舊入口（只轉接，不再顯示舊卡片）

- 預約美容、漂亮一下 → 線上購物
- 一起野放、野放一下、活動中心、嗷嗚／開箱舊入口 → 正式主選單
- 回家、還有很多故事 → 正式主選單
- 舊 `hub_*`、`chaos_*`、`activity`、`unbox`、`contact` postback → 清除附帶參數後轉正式入口

轉接器只保留功能意圖；舊 payload 內的店家、商品、SKU 或 variant 參數不會進入交易流程。

## 暫留但無正式路由呼叫

- `comic-menu.ts` 與 `flex-hubs.ts` 內的舊世界 presenter：僅供既有測試與短期回滾比對，Webhook 與 postback 正式路由不得 import 或呼叫。
- 雞霸開箱既有進行中 session／postback handler：只讓已開始的狀態機完成，不再提供正式入口。

## 刪除條件

確認線上既有舊訊息的點擊量歸零，且回滾期結束後，才可另案刪除舊 presenter 與素材；本次不直接刪除交易或活動資料。
