# 會員 03｜撤銷與重新綁定期間的讀取驗收

本輪獨立小任務完成／Claude 審查待補。CLAUDE_BLOCKED。只新增合成測試與文件。

## 版本與交接

- 隔離分支 feat/fm-member-03-inflight-recovery，草稿 #801。沿用 #793 的既有帳本及合成會員預覽，不重建模型。
- Parent 為 feat/fm-member-03-proposal-composition@a16def530fe9abf42ab99332bab4a64b202c08d7。
- 遠端測試提交 50d890ee18925d7a3a27b09f1dd2f4e5e823a14f，與雲端工作樹 b695fa0f 的 Git tree 4443ba836f74d12cbef7c6875f062fe078ad7a38 相同。交接提交為本檔首次出現的提交。
- 已讀 #800 最新交接、W1-weekly-plan、01-booking-handoff，核對 89898d1。DB main 39ff48bc 與 #793 的 AGENTS 一致。#785、#787、#793、#795、#796、#799、#800 皆 open，Vercel success。#763、#769 已合併。Theme main 6f6e5236 與 #6 根目錄 AGENTS 404，#7 有草稿規則，#6、#11 無 combined status 明細。未動主題、MIN-9、購物車或結帳。
- #801 測試提交查核時 Vercel success，GitHub Actions 0 筆。文件提交後請依最新 head 重查。未執行部署。

## 去識別審查與決定

雲端沒有 claude 指令，也沒有可呼叫的已授權 Claude 工具。模型未知，前後置均未收到意見，無 Claude 建議可採納或拒絕。恢復後先補審 #800 及本輪最新差異。以下為本代理依測試證據作的決定。

1. 採納沿用現有合成帳本，保持舊登入不變，只讓權威綁定狀態改變，避免僅測模擬登入欄位改動。
2. 採納新增單一回歸檔。拒絕重寫已有的撤銷邏輯或擴大到正式入口，因現有合約足以驗證。
3. 待查真實工作階段、外部快取與多節點撤銷。不能由測試推論已送出的資料可收回。

以下檔案相對於 docs/fm-member/claude-rounds/，SHA-256 以完整 UTF-8 檔案計算。

- 前審 briefings/20261216T002632Z-03-inflight-recovery.md
  694298412a1ef696c344d4c47f522c800acf2f93489e9f6d392165abf3f0a41c
- 後審 briefings/20261216T002907Z-03-inflight-recovery-post.md
  7176f85997975fd74d73878292c9faa90b478c5ac39eaecccf4740ece3d169ef

## 驗收

- docs/fm-member/03-inflight-recovery.test.mjs 加上述兩份待審摘要及本交接，共四個新檔。
- 先測 Shopify 與 LINE 訂單、購物與換罐兩種餘額，交叉測同帳號重新綁定及另一帳號接替。暫停讀取後撤銷，未驗證拒絕，驗證後重新綁定，重送兩個操作仍僅兩筆稽核，同鍵改目標拒絕。
- 新本人經模擬入會回程可讀到原內容。舊登入重試不再進入受保護讀取，延遲結果與之前準備的輸出反覆取用皆隱藏。兩店兩寵、原訂單與點數事件不變。
- Node v24.24.0。首次 2 過 2 敗，測試用換罐事件少了必填 origin，補齊兩筆模擬來源，沒有改既有驗證。node --test docs/fm-member/03-inflight-recovery.test.mjs 為 4 過。node --test docs/fm-member/*.test.mjs 兩次均 595 過、0 敗、0 跳過。node --check 新檔、git diff --check 通過。
- 未跑全專案建置、正式 API、實際登入、真人、資料庫並行、金流或顧客發送。沒有改 schema、權限、環境或正式資料。回滾僅關閉 #801，無資料回復步驟。

## 唯讀核對與下一步

- 本輪直接讀取 Shopify 上架規格 303 個唯一 ID、有效活動 15 項。HQ ProductPriceTier 依規格 ID 對應 220 唯一、83 缺漏、0 多筆。未依 SKU 補位，唯一不代表可推薦。
- 指定 2026/01/05 報價與當下 SUISA 上架 34 規格再比對。31 個單一條碼匹配且現價等於表列底價，另 3 個雙入組未取得獨立條碼證據。全數排除，未確認更新報價、完整成本及庫存條件，未重排選品、未核准折扣。
- #769 合併後 main 的 isFivePackItem 仍接受 weekly 類別。下一輪 W2 先查 LINE 任務是否已修，僅就現有獨立驗證器補缺少的混合購物車案例，4 包合格加 1 件僅週優惠不得湊滿門檻。既有測試已涵蓋時改查 W1 分頁一致性，勿同寫 shop-checkout.ts。
