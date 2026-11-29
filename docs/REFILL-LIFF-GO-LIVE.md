# 換罐 LIFF 付款 — 上線檢查清單

## 測試資料一鍵灌入

先確認已 `prisma migrate deploy`（含 `20260728010000_refill_payment`），再執行：

```bash
# 使用 .env 的 DATABASE_URL／DIRECT_URL
npm run refill:seed-test
```

會建立：

| 項目 | 內容 |
|------|------|
| 測試店 | `MER-REFILL` 匠寵換罐測試店 |
| POS | `refilltest` / `furmosa2026` |
| 對照店 | `MER-OTHER`（測跨店不可交付）`othertest` / `furmosa2026` |
| 會員 A | Milo，issued 罐 `88001101`／`88001102` → NT$99 |
| 會員 B | 小花，無空罐 → NT$129 |
| 新罐庫存序號 | `88002201`–`88002204` |
| POS 待換罐 | 一筆 Milo 已付款待收空罐訂單 |

腳本可重跑（冪等）。

---

## 環境變數

| 變數 | 說明 |
|------|------|
| `LINE_LIFF_ID_REFILL` | 換罐 LIFF App ID |
| `ECPAY_MERCHANT_ID` | 綠界商店代號 |
| `ECPAY_HASH_KEY` | HashKey |
| `ECPAY_HASH_IV` | HashIV |
| `ECPAY_PAYMENT_URL` | Stage 或正式 AIO URL |
| `ECPAY_RETURN_URL` | 可選；預設 `{APP_URL}/api/payments/ecpay/return` |
| `ECPAY_ORDER_RESULT_URL` | 可選；預設 `{APP_URL}/api/payments/ecpay/callback` |
| `NEXT_PUBLIC_APP_URL` | 公開網域（組 return／callback 用） |
| `WAITING_FOR_JAR_RESERVATION_DAYS` | 忘帶罐保留天數（預設 14） |

## LIFF 設定

1. LINE Login 頻道 → 新增 LIFF  
   - Endpoint：`https://<domain>/liff/refill`  
   - Size：Full  
2. 將 LIFF ID 寫入 `LINE_LIFF_ID_REFILL`  
3. 富選單／聊天「換罐計劃」會在已開戶＋已設定時顯示「我要換罐」  
4. 店家 QR：`https://liff.line.me/<LIFF_ID>?storeId=<Merchant.merchantId 或 id>`

## 綠界設定

1. 使用 Stage 金鑰驗證 CheckMacValue  
2. OrderResultURL（Server）：`https://<domain>/api/payments/ecpay/callback`  
3. Client 導回：`https://<domain>/api/payments/ecpay/return`  
4. **付款真相以 callback 為準**；前端僅 polling 狀態  

## Migration

```bash
npx prisma migrate deploy
```

Migration：`prisma/migrations/20260728010000_refill_payment`

## 上線前

- [ ] migrate deploy 成功  
- [ ] ECPay Stage 走完一筆 NT$99  
- [ ] 重複 callback 不重複改狀態  
- [ ] 金額竄改（TradeAmt≠訂單）拒絕對帳  
- [ ] 無 `issued` 舊罐 → 走首罐 129  
- [ ] 有 `issued` 舊罐 → 99  
- [ ] 跨店 POS 無法交付  
- [ ] 只有帶合格空罐並完成交付的原單可入點一次；首罐、補差額取罐與未交付不入點（#705、#710）
- [ ] 忘帶空罐：保留／補 30 兩路  
- [ ] 既有 LINE 兑碼（unused→used）仍可用  

## 2026-11-29 隔離驗收｜新罐序號與原單

草稿 PR #714 的 `88d4114`，基準 CI [46213770044](https://github.com/aa89976566/furmosa-DB/actions/runs/46213770044) 通過。本節新增的計點檢查另在隔離 PostgreSQL 執行，使用模擬付款回呼與攔截的 LINE 請求。

每案先完成 POS 原單交付，再以相同的測試新罐序號同時呼叫兩次 LINE 共用登錄服務。每案只寫一筆序號點數，四案的 POS 原單均未記錄該新罐序號。

| 原單情境 | 預期入點 | 實際入點 | 計點結果 |
| --- | ---: | ---: | --- |
| 首罐 NT$129 | 0 | 1 | 未通過 |
| 帶合格空罐續罐 NT$99 | 1 | 1 | 點數符合，未對回原單 |
| 未帶空罐，同單補 NT$30 取罐 | 0 | 1 | 未通過 |
| 改天帶合格空罐取貨 | 1 | 1 | 點數符合，未對回原單 |

目前的 LINE 登錄按序號記點，POS 交付只記實體空罐驗收與已交付品項。實作前須確認怎麼把實際交付的新罐識別帶到原單，並保留既有店家序號登錄的用途。還須實測手機 LINE 與隔離測試金流。

## 2026-11-29 隔離驗收｜重複入帳與主倉扣料

以草稿 PR #714 的 `40791dd` 重跑四案。基準 [CI #46279619169](https://github.com/aa89976566/furmosa-DB/actions/runs/46279619169) 通過 POS 瀏覽器驗收。以下結果來自另跑的隔離 PostgreSQL 測試。四案各使用新序號、定價 NT$99 的測試罐、20 克配方及主倉原料 100 克。

| 情境 | 預期／實際入點 | 新罐綁回原單 | LINE 新增已付款銷售 | LINE 額外扣主倉原料 |
| --- | --- | --- | --- | --- |
| 首罐 NT$129 | 0／1，未通過 | 未通過 | NT$99，未通過 | 20 克，未通過 |
| 續罐 NT$99 | 1／1 | 未通過 | NT$99，未通過 | 20 克，未通過 |
| 同單補 NT$30 | 0／1，未通過 | 未通過 | NT$99，未通過 | 20 克，未通過 |
| 改天帶空罐取貨 | 1／1 | 未通過 | NT$99，未通過 | 20 克，未通過 |

每案以模擬簽章回呼確認付款，完成 POS 交付，再並行登錄同一測試序號兩次。序號只受理一次，POS 店庫也只扣一罐。等待 LINE 背景入帳後，四案都多出一筆標為已付款的銷售，主倉原料由 100 克降為 80 克。測試全程無實際扣款或正式 LINE 訊息。

上線驗收需在序號綁定原單後重跑四案，確認 LINE 登錄只依原單入點、無額外銷售、無額外主倉扣料，且獨立店家兌碼沿用既有流程。

### 重跑序號與對帳驗收

在已完成測試遷移、可丟棄的本機 PostgreSQL 上，將 `REFILL_TEST_DATABASE_URL` 指向 loopback 的 `ci` 或 `refill_test` 資料庫，再執行：

```bash
NODE_ENV=test REFILL_SERIAL_ACCEPTANCE=1 node --import tsx --test \
  lib/refill/__tests__/first-jar-acceptance.test.ts
```

逐案輸出預期與實際點數、原單綁定、增開銷售及門市和主倉庫存。任一條件未通過即回傳失敗。測試會保留已入帳的合成資料作為證據，請在單次使用的隔離資料庫執行。

草稿 PR #714 的 CI 另設「Refill serial and accounting acceptance」步驟，結果與四案明細在該次執行的摘要。專項失敗時仍會執行既有建置及瀏覽器測試。一般 CI 的結論無法代替專項結果。

### 已綁定原單的防重入帳

以隔離測試資料預先把新罐序號綁到同會員的已付款、已完成原單，再重送 LINE 登錄。四案皆未新增銷售，主倉原料維持 100 克，門市仍各只扣一罐。首罐與補差額仍各入 1 點，點數驗收未通過。未綁定原單的四案仍可重現前述缺口。正式序號綁定流程確認後，須用該流程重跑。

### 已綁定原單的點數與防重

同會員的已付款原單完成交付後，LINE 序號登錄依原單的空罐驗收結果計點。帶空罐原單只入點一次，點數帳以原單 ID 核對。首罐及補差額取罐保留序號登錄紀錄，點數為 0。

隔離 PostgreSQL 以模擬簽章付款及 POS 交付，四案各建立新測試序號，接著由測試程式寫入原單的序號欄位並並行登錄兩次。

| 情境 | 預期／實測點數 | 序號登錄 | 額外銷售／主倉扣料 |
| --- | --- | --- | --- |
| 首罐 NT$129 | 0／0 | 受理一次 | 0 筆／0 克 |
| 帶空罐續罐 NT$99 | 1／1 | 受理一次 | 0 筆／0 克 |
| 同單補 NT$30 取罐 | 0／0 | 受理一次 | 0 筆／0 克 |
| 改天帶空罐取貨 | 1／1 | 受理一次 | 0 筆／0 克 |

四案的原單、點數帳、門市單次扣庫及主倉庫存均吻合。另測舊 POS 已在同單入 1 點且原單缺少入點時間時，LINE 登錄後仍合計 1 點。草稿 CI 的「Refill points with a pre-linked fixture」用 `REFILL_SERIAL_ACCEPTANCE=linked-fixture` 重跑。

現有 POS 交付走完整流程時，四案仍未把新罐序號寫入原單，LINE 因此沿用獨立店家登錄。四案各多增 NT$99 銷售、額外扣主倉 20 克，首罐與補差額各誤入 1 點。正式綁定方式及手機 LINE、隔離金流均待驗收。客人目前使用官方 LINE 手動輸入序號。

### 預先綁定新罐的會員核對

在隔離測試以同一家店的另一位會員，先登錄已綁定原單的續罐序號。修正前，另一位會員取得 1 點並消耗序號。修正後，四案都拒絕非原單會員，提示核對序號或聯絡門市，序號維持可供原會員登錄。若同一序號對應兩筆已付款且完成的原單，也拒絕登錄並保留原資料。

原會員接著登錄同一序號兩次，四案維持 0／1／0／1 點，未產生額外銷售或扣庫。此測試使用預先綁定的隔離資料，現行 POS 交付的綁定缺口仍待驗收。

### LINE 文字序號與事件重送

四案各用新測試序號。模擬付款及 POS 交付後，將原會員手打的 8 位文字送入 LINE webhook，使用測試簽章並攔截所有 LINE 網路請求。每案收到兩次不同的序號訊息及一次相同事件的重送。LINE 回一次登錄成功、一次「序號已使用」，回呼重送不多回一則。

預先綁定的四案中，LINE 顯示與點數帳皆為 0／1／0／1 點，庫存與營收符合原單。以現行 POS 交付資料重跑時，四案均未綁回原單，點數、營收及庫存缺口維持原驗收結果。此測項覆蓋伺服器收到手打訊息後的完整路由，手機程式與隔離金流仍待實機驗收。

### 取罐及 LINE 登錄完成後重送

四案各以新測試序號完成 LINE 登錄後，同時重送已收款的模擬綠界回呼與同一筆 POS 交付。補差額案重送原價款 NT$99 及差額 NT$30 的兩筆回呼。四案的回呼均回覆 `1|OK`，POS 辨認為已完成交付。

重送前後的原單、付款紀錄、點數帳、銷售、門市與主倉庫存一致，付款成功及交付稽核筆數、通知工作數、LINE 交付訊息均未增加。回呼重送的稽核另行保留。以現行 POS 交付及測試預先綁定各跑一輪，重送檢查皆通過。現行 POS 交付仍有原單綁定、點數與對帳缺口。
