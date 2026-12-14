# W3｜Shopify／LINE 原通路訂單鍵去重模擬

2026-12-14 接 W2 `cb3bcf6`、會員 `74c9b39`、DB main `6bff6da`、主題 main `6f6e523`。兩隔離分支 Preview 成功；#763 仍為 `7e41587` 且保留原價加入缺口。主題根無 AGENTS.md。未介入 MIN-9、其他 PR 或正式環境。

## 本輪交付

- `cross-channel-intake.ts` 只接受已由可信伺服器驗證的合成 create 事件。唯一訂單鍵為來源＋店鋪＋原通路訂單 ID；Shopify 與 LINE 即使文字單號相同也不合併。
- 事件以來源＋店鋪＋create＋event ID 去重。同事件同內容回 duplicate；同事件換內容回 conflict。另一事件重送同快照不重建訂單。較舊來源版本不覆蓋，等版本不同內容需人工複核。
- 未付款、部分付款、退款及非 TWD／金額缺漏都仍建立 `NEW` 審核殼並帶 blocking issue；付款成功也不會自動變成 READY 或建立物流。
- 明確拒絕額外手機、姓名、Email 或會員欄位參與唯一鍵，不能用聯絡資料猜測跨通路同一人。公開結果只回 disposition 與匿名數量。

## 驗證與限制

- 新增 19 項隔離測試，涵蓋兩通路、兩店、事件重送與衝突、版本亂序、付款狀態、幣別／金額缺漏、未驗證來源、識別欄位注入及回覆最小化。
- 本輪匿名唯讀快照：Shopify 126 個 active 商品、286 個規格；HQ 2,326 筆 active `ProductPriceTier`，其中 43 筆缺 Shopify variant ID、2,283 個相異 variant ID、0 組重複 variant ID。相較上一輪 HQ 增加 2 筆 active／2 個相異 ID，但本輪不推定來源、不自動合併。
- 純記憶體同步模型，未接 Prisma、webhook、真實 LINE、Shopify、付款、退款、庫存、點數或 HQ。正式接入必須沿用既有 `persistShopifyIntake` 交易、OMS issue 與 READY gate，不得建立平行正式入口。
- 下一輪 W3 接付款與退款事件：只更新既有原通路訂單，不得用 paid／refund 事件替代 create 唯一鍵；再連接 06 點數事件，規則未核准時只標待查，不發點或回補。
