# POS-01 Domain Contract

> **地位：** POS 帳務／庫存／美容券／結算的單一領域合約（可執行純函式對齊本文件）
> **版本：** v1.11
> **日期：** 2026-09-24
> **基準：** `origin/main` @ `bbe580975af62476d62884813ad8b73bf2984b96`
> **範圍：** 本版只對齊店家佣金與商務方案規格；`lib/pos/domain-contract.ts` 及 runtime 另案驗證。**不含** schema、migration、UI、API、DB 寫入、runtime caller、部署
> **對齊：** 既有憲法見 `docs/FURMOSA-OS-DOMAIN-SPEC-v1.md`；本文件凍結 POS 帳務方向與結算鎖定。衝突時，本合約的「已確認規則」優先，且不得猜未決事項
> **下一步：** 三方 review 通過前不得進入 POS-02

---

## 0. 這份文件在做什麼

Furmosa 店家 POS 之後會處理寄賣銷售、LINE／綠界收款、庫存、美容券與月結。
若金額、方向或狀態各寫各的，結算會算錯。

本合約先把「可以做／不可以做」寫死，並用**不連資料庫的純函式**對齊。
**現有 Production 行為零改變**：沒有任何頁面、API 或排程會呼叫這份模組。

---

## 1. 已確認規則（Frozen）

| ID | 規則 |
|----|------|
| R1 | Phase 1 每個實體門市一個 **active** POS 帳號。schema **不必**封死未來多帳號。 |
| R2 | **目前店家 POS 只支援寄賣叫貨／補貨**；店內交易由店家收款。買斷僅能由 HQ 後台建立或審核，未完成店家端流程前不得在 POS 顯示或送出。 |
| R3 | 一般寄賣佣金以**店家 × SKU 特約 → SKU 有效預設 → 商品類型基準**解析：肉乾／一般零食基準 20%，凍乾基準 30%。寄賣補貨不允許逐單覆寫佣金；若未來需要逐批不同佣金，必須先建立批次庫存追蹤。運費在訂單建立時獨立決定，不參與佣金解析。命中規則的優先序以 `docs/FURMOSA-MERCHANT-ACCOUNTING-CONTRACT-v1.md` 為準；缺少必要規則一律 fail closed。每張 completed sale **line** 依該 line **實際成交總額**算一次，並永久 snapshot 商務方案、SKU 商務版本、rate／amount與規則來源。退款 line 另存 `commissionReversalSnapshot`。本筆回沖＝原 commission snapshot − 退後剩餘淨額依原 rate 應得佣金 − 既有已回沖；**不得**每筆只做 `round(退款×rate)`。既有 unique refund lines 的累計回沖必須**精準等於** `原 commission snapshot − round((原成交 − 累計退款金額) × 原 rate)`；少回沖與超回沖都 fail closed。全額退完時累計回沖必須精準等於原 snapshot。月結**只加總 snapshot**。 |
| R4 | **嚴禁負庫存**。`available = onHand - reserved`，且不可為負。低庫存可一鍵補貨；只有 `merchant_restock` 首次進入 **`received`** 才增加店庫存，`delivered` 只表示物流送達。庫存操作 fingerprint 必須含 server 已解析的 `inventoryAggregateId`（至少 authoritative `merchantStockId`，可唯一代表 merchant＋product＋tier）。client 傳入的聚合 ID **不可直接信任**。 |
| R5 | 已 `approved` 的結算 **lines／amounts 永久鎖定、不重開**。只允許 `approved → paid` 並寫付款 metadata。錯誤以**次期 adjustment** 處理。 |
| R6 | 店家可提出額外加減款，**HQ 核准**；店員不可改佣金或結算。 |
| R7 | 買斷價格由 HQ 後台伺服器依 SKU 商務規則重算；匠寵雞霸最低 30 件，30–49 件 25% 折扣、50 件以上 30% 折扣。此規則不提供 POS 操作。未達門檻、缺成本審核或缺有效規則一律 fail closed。買斷折扣不是寄賣佣金。 |
| R7 | LINE／綠界由 Furmosa 收款的指定門市訂單，該店仍取得**普通佣金**；必須和店收現金使用**不同帳務方向**。退款／沖銷必須產生**相反方向**的債權與佣金回沖。 |
| R8 | 美容券**完全獨立於商品**。取消申請的 `voucherId` 必須等於被取消券。HQ 核准產生不可變、冪等的點數 +10 與固定補貼 reversal line（正整數金額；方向表達債權；引用 requestId／redemptionId／voucherId／actor／reason／idempotencyKey）。原補貼未鎖定：`merchant_owes_hq` 抵銷原 `hq_owes_merchant`。原補貼已進 approved／paid：原期不改，次期 `merchant_owes_hq` adjustment。`decideVoucherCancellation` 固定順序：先 parse／驗證 actor allow-list 且必須是 HQ → 再驗 request identity → 再驗 idempotency key → 再查 existing result／比 fingerprint。同內容回 `duplicate=true`，即使目前券已是 `cancelled`、申請已是 `approved`。**approve／reject 重送每次都必須重驗 HQ**，不可因已有結果跳過授權。同 key 但 fingerprint 不同必須 throw。只有沒有既有 result 才檢查券＝`redeemed`、申請＝`pending`。新請求拒絕空／空白 idempotencyKey、requestId、voucherId、redemptionId、reason。`rejected` 同樣走冪等，不可重複改狀態。自然過期不退點。未知 tier throw。 |
| R9 | 未付款 checkout／payment intent **24 小時**失效；未付款**不** reserve。付款成功才進 `paid_reserved` 並原子 reserve。`paid_reserved` **不**自動 expire／退款／釋放；逾期未領轉客服。 |
| R10 | 完成交易、核銷、結算**不可 update/delete 原事實**，只能 reversal／adjustment。原 `completed` sale **永不修改或刪除**。`amountTwd` 是財務 fully_reversed 的唯一完成條件；quantity 只表示實物／庫存，不阻擋金額全退。 |
| R11 | **退款庫存（原 O1，已凍結）。** 只有店家提出退款，HQ 核准；沒有 customer actor，顧客不可直接提出。原 sale／online snapshot 與佣金 snapshot 永不修改；退款與庫存效果都是新的 immutable effects。未履約取消：只 `release` 該 reservation（`reserved -= qty`、`onHandDelta=0`），不得 restock。已履約且實物退回、HQ 核准：未拆封良好可再售 → `restock_sellable`（`onHand += qty`）；已拆封／破損／變質／污染／其他不可售 → `loss_unsellable`（`onHandDelta=0`＋loss intent；`other_unsellable` 必須有 trim 後非空說明）。已履約但沒有實物退回 → `no_stock_effect`，不 release、不增加 onHand、不假裝 restock／loss。有庫存效果時，處置 qty 必須精準等於本次財務 `requestedQuantity`；財務數量為 null 時只允許 `no_stock_effect`。`pos_sale_line` 只能搭配 `merchant_collected`；`online_sale_snapshot_line` 只能搭配 `furmosa_collected_line_ecpay`。已鎖結算的退款與佣金沖銷進次期 adjustment。首次純 plan：`currentPersistedStatus='approved'`、`proposedNextStatus='completed'`，只代表待同一 DB transaction 提交。`StoredRefundCompletion` 只代表原子交易已 commit，固定 `persistedRequestStatus='completed'`，並保存 committed outcome。正常重試必須是 persisted `completed` + existing completion + 相同 request fingerprint + adapter 從 DB 重建的完整 `committedEffectsProof`，回 duplicate 與原 outcome，不重算。existing + 仍 approved、completed 但沒有 existing、或 existing 但 proof 不完整，都是原子不一致，fail closed。權威來源只有 `pos_sale_line` 與 `online_sale_snapshot_line`；線上來源是既有 Order／Payment／Fulfillment 的 projection，不建立第二套 payment／fulfillment 狀態。 |

### 1.1 安全（實作時必須遵守，本階段只寫進合約）

- **所有 client input 皆不可信。**
- Client 可以提交 `actualUnitPriceTwd`、退款請求數量與金額，當**業務輸入**。
- Server 必須重查／自行計算：商品、庫存、`inventoryAggregateId`（authoritative `merchantStockId`）、原交易、可退上限、`merchantId`、`collectionChannel`、`commission`／rate／amount、`direction`、`paymentStatus`、`voucherAmount`／tier／face、結算狀態與路由、退款來源、履約／實物退回事實與處置。完整清單見 `SERVER_MUST_RESOLVE_FIELDS`。
- `inventoryAggregateId` 只代表 **server 已解析**的權威庫存聚合身分。client 值不可直接信任，也不可只靠 `source` 標記。
- Client **不得自稱** server／HQ。本階段純函式只接受呼叫邊界已驗證的 canonical facts。**runtime auth 尚未實作。**
- 佣金與帳務方向**只由 server 算**。
- 不用 Float 建立新財務真相。中間值或結果超出 safe-integer 必須 throw。
- 不按中文店名辨識豬窩。豬窩只能使用待確認的 immutable IDs（O3）。
- 不把美容券當商品折價券。
- `collectionChannel`、`voucherTier`、`actor`、所有 status 都有 runtime allow-list；未知或大小寫不符**一律 throw**，不可 fallback。
- **沒有**「標 `source: 'server'` 就算已驗證」這種檢查。任何此類標記都**不能**宣稱能驗來源。

---

### 1.1 HQ 買斷流程的不可變界線

1. POS 只顯示寄賣可售 SKU。買斷由 HQ 後台建立；未來若開放店家端，必須重建購物車與報價，不能沿用寄賣補貨單。
2. 寄賣：商品入店後仍為 Furmosa 庫存，零售完成才形成店家佣金與月結來源。
3. 買斷：訂單確認時產生店家對 Furmosa 的 B2B 應收；付款／授信成立與出貨收貨完成後，商品才轉為店家自有庫存。該 SKU 的日後零售不形成寄賣佣金或月結來源。
4. 匠寵雞霸建議售價 NT$165；買斷 30–49 件單價 NT$123.75、50 件以上 NT$115.50。數量僅可依 SKU 明確彙總，不可跨不同單位湊門檻。
5. 每張訂單必須 snapshot 模式、規則版本、零售參考價、折扣、買斷單價、數量門檻、運費負擔與付款條件；用戶端輸入的價格一律不可信。

---

## 2. 尚未決定（OPEN — 不得猜測）

| ID | 項目 | 為什麼不能猜 |
|----|------|----------------|
| O3 | **豬窩三店正式 immutable IDs** | 不可用「豬窩」店名比對。所有合作店新券使用 `standard_200`，歷史券依原票面處理 |
| O4 | **SKU 與店家商務設定實際值** | 每家店可獨立啟用寄賣、買斷與換罐模組；SKU 的一般／Premium、寄賣預設、買斷預設，以及店家特約例外尚須由 HQ 設定，不得由工程師猜測 |

O1 退款庫存已凍結為 R11／`POS_01_REFUND_INVENTORY_POLICY`，**不再**列為 OPEN。
未付款 24 小時失效、已付款不自動 expire，已凍結（R9），**不要**和逾期未領客服規則混為一談。
O3 在程式裡以 `POS_01_OPEN_DECISIONS` 標註。任何函式都**不得**假裝已決定豬窩正式 ID。
O4 不影響寄賣基準 20%／30% 的定義，但在 SKU 商務屬性與個別店家模組正式輸入前，不得假裝已知 Premium 或特約條件。同店可以同時有寄賣與買斷；每張店家訂單仍只能使用一種明確帳務語意。

---

## 3. Canonical 狀態與轉移（allow-list）

未列出的轉移一律拒絕。
**同一狀態再轉一次（from === to）視為重複轉移，拒絕。**
未知狀態 throw。終態不可再改寫原事實。

### 3.1 收款通道 `CollectionChannel`

| 值 | 意思 |
|----|------|
| `merchant_collected` | 店家收款（店內現金等） |
| `furmosa_collected_line_ecpay` | LINE／綠界由 Furmosa 收款 |

### 3.2 帳本方向／種類

| `LedgerDirection` | 意思 |
|-------------------|------|
| `merchant_owes_hq` | 店家欠總部 |
| `hq_owes_merchant` | 總部欠店家 |

| `LedgerKind` | 意思 |
|--------------|------|
| `ordinary_commission` | 一般寄賣佣金（sale line snapshot） |
| `voucher_fixed_subsidy` | 美容券固定補貼（不計普通佣金） |
| `merchant_proposed_adjustment` | 店家提出、HQ 核准的額外加減款 |
| `next_period_adjustment` | 已鎖結算的差異，記入次期 |
| `reversal` | 沖正一筆已完成事實（另寫新紀錄，不改舊列） |

### 3.3 銷售 `SaleStatus`（原列）

```text
draft → completed | cancelled
completed → （終態，永不改、永不刪）
cancelled → （終態）
```

`fully_reversed` **不是**可寫回原 sale 的狀態。它是依退款 line **投影**出來的：

| 投影 | 條件 |
|------|------|
| `not_reversed` | 尚無退款 |
| `partially_reversed` | 已退一部分，未達原可退餘額 |
| `fully_reversed` | 累計 `amountTwd` 用盡原成交額。quantity 不參與此判斷 |

### 3.4 退款／沖銷 line contract

原 completed sale 與佣金 snapshot 永久不改。每一筆退款是**新 line**：

| 欄位 | 誰決定 |
|------|--------|
| `originalSaleId` | server（原交易） |
| `amountTwd` | 財務 reversal 的**唯一完成條件**；client 可請求，server 驗整數與上限 |
| `quantity` | 只表示實物退回／庫存處理；不得阻止金額全退後 `fully_reversed` |
| `originalCollectionChannel` | server 從原 sale；runtime 未知值一律 throw |
| `originalCommissionRateSnapshot` | server 從原 sale snapshot |
| `commissionReversalSnapshot` | server 用剩餘淨額算法寫入 |
| `idempotencyKey` | 同 key＋完整相同 fingerprint → 回既有 line／`duplicate=true`。saleId／amount／quantity／channel／rate／`commissionReversalSnapshot` 任一不同 → throw |

佣金回沖＝原 commission snapshot − `round(退後剩餘淨額 × 原 rate)` − 既有已回沖。
累計金額不超原 gross；有提供 quantity 時不超原 quantity。
既有 unique refund lines 的 fingerprint **必須含** `commissionReversalSnapshot`。先比完整 fingerprint 再去重；同 key 但 snapshot 不同必須 throw，不可靜默忽略壞 duplicate。
`refundableRemainder`／既有 ledger 必須驗：
`sum(commissionReversalSnapshot) === 原 commission snapshot − round((原成交 − sum(unique 退款金額)) × 原 rate)`。
少回沖與超回沖都 **fail closed**，不是只驗 `<=`。
`originalCollectionChannel`／`originalCommissionRateSnapshot` 也必須與原 sale snapshot 一致。
已鎖結算上的 refund：**只能**進次期 adjustment。

### 3.5 退款申請 `RefundStatus`

```text
requested → approved | rejected
approved → completed
rejected / completed → （終態）
```

- 只有店家提出＝`requested`；HQ 核准／拒絕＝`approved`／`rejected`。沒有 customer actor。
- `approved` 是 persisted HQ decision，還不是完成。
- 首次純 plan：`currentPersistedStatus='approved'`、`proposedNextStatus='completed'`。這只是待同一 DB transaction 提交的計畫，**不是**已持久化 completed。
- `StoredRefundCompletion` 只代表原子交易已 commit：固定 `persistedRequestStatus='completed'`，並保存 `committedOutcomeSnapshot`（commission reversal、ledger direction／kind、settlement destination／status-at-execution、inventory effect、source）。
- 正常重試必須同時具備：persisted `refundStatus='completed'`、existing completion、相同 request fingerprint、以及從 DB 重建的完整 `committedEffectsProof`。回 `duplicate=true`、`currentPersistedStatus='completed'`、`proposedNextStatus=null` 與 stored effects，不產生新 effects。
- existing completion + 目前仍 `approved`＝原子狀態不一致，fail closed，不當 duplicate。`completed` 但沒有 existing completion 也 fail closed。
- 若 existing completion 代表 financial line 已 commit，`existingRefunds` 必須有相同 stored financial line／identity；缺失＝partial persistence，fail closed。
- 正常 duplicate 還必須逐項核對 `committedEffectsProof`（即 persistedEffectReceipts）：這只代表未來 adapter 從 DB 讀回的證據，**不是** client 輸入，合約也不寫 DB。必須涵蓋 `committedOutcomeSnapshot` 宣稱的全部 effects：refund reversal line（既有 `existingRefunds`，完整 fingerprint 一致）、financial ledger receipt（reference／refund line／idempotency、正金額、direction、kind、settlementDestination／status-at-execution 與 stored financial outcome 完全一致）。`inventoryEffect != null` 時：disposition receipt 必須存在且 source／refund request／source line／inventoryAggregateId／qty／disposition／condition／reason 一致；`restock_sellable`／`release_only` 依契約核對所需 receipts；`loss_unsellable` 必須有 loss receipt 且 qty／reason／aggregate 一致；inventory ledger receipt 必須存在且 aggregate／operation／qty／onHandDelta／reservedDelta 與 stored effect 一致；MerchantStock delta／applied result receipt 必須存在且相同 aggregate／deltas。缺任一、多餘、矛盾、或 aggregate／qty／delta／fingerprint 不同都 throw。`inventoryEffect == null`／`no_stock_effect` 時不得出現 disposition／loss／inventory ledger／stock delta receipts。existing completion 但未提供完整 proof 一律 fail closed；只有 proof 完整才 `duplicate=true`。
- 未來 adapter 必須在同一 DB transaction 成功寫入 refund line、financial ledger、disposition／loss、inventory ledger、MerchantStock delta、idempotency result 後，最後才把 request 改成 `completed`，並從 DB 重建 proof。任一步 rollback：persisted 仍是 `approved`，且不得留下 StoredRefundCompletion。**不可信任 client supplied proof。**
- `rejected`／`completed` 為終態；同一狀態再轉一次也拒絕。
- 權威來源：`pos_sale_line` 只能搭配 `merchant_collected`；`online_sale_snapshot_line` 只能搭配 `furmosa_collected_line_ecpay`。線上來源保留 `sourceOrderId`／`sourceSnapshotLineId`，是既有 Order／Payment／Fulfillment 的 projection，**不**產生新的 payment／fulfillment 狀態。
- 庫存效果見 R11。有庫存效果時 qty 必須等於本次 canonical financial `requestedQuantity`；`requestedQuantity=null` 只允許 `no_stock_effect`，且 request fingerprint 仍保留該 null identity。
- `requestFingerprint` 只用固定欄位 serializer，含不可變／本次 request 身分：idempotency／refund request、amount、financial qty／null、immutable source sale IDs／gross／channel／rate／commission snapshot、O1／source identity／aggregate／condition／reason。**不含**之後可合法變動的 current settlement status／routing。
- 查到 existing key 後先比 request fingerprint：相同回 stored outcome，不依現在可能已變的 settlement 重算；不同 request throw。只有新請求才依當下 settlement 計算 outcome。
- 每次仍先驗 HQ 與 request／source identity。

### 3.6 LINE 到店取貨 `FulfillmentStatus`

```text
pending_payment → paid_reserved → ready_for_pickup → picked_up
pending_payment → expired | cancelled
paid_reserved → refund_pending → refunded
ready_for_pickup → refund_pending → refunded
```

未付款：24 小時後 `pending_payment → expired`，**不** reserve。
已付款：`paid_reserved` **不**自動 expire／退款／釋放。逾期未領只轉客服；人工才走 `refund_pending`。

### 3.7 保留 `ReservationStatus`

```text
reserved → consumed | released | expired
consumed / released / expired → （終態）
```

### 3.8 補貨申請 `RestockRequestStatus`

```text
draft → submitted | cancelled
submitted → under_review | cancelled | rejected
under_review → approved | rejected | cancelled
approved → converted_to_shipment
converted_to_shipment / rejected / cancelled → （終態）
```

**`approved` 不可再 → `rejected`，也不可改寫為 `cancelled`。**
`draft`／`submitted`／`under_review` 在尚未核准前都可轉 `cancelled`。
`approved`／`converted_to_shipment` 只能另建 immutable cancellation／reversal plan，並視情況處理 shipment；不得把原 request 改成 `cancelled`。
取消計畫必須與 canonical allow-list 完全一致：

| 申請 | 出貨 | 模式 | 是否改寫原申請 |
|------|------|------|----------------|
| draft／submitted／under_review | 無 | `status_transition` → `cancelled` | 是（allow-list 允許） |
| approved | 尚無出貨 | `cancellation_event` | 否 |
| converted_to_shipment | pending／packed | `cancellation_event` + `cancel_shipment` | 否 |
| 任一 | shipped／delivered／received | 不可 | — |

### 3.9 補貨出貨 `RestockShipmentStatus`

```text
pending → packed | shipped | cancelled
packed → shipped | cancelled
shipped → delivered
delivered → received
received / cancelled → （終態）
```

此狀態機只適用 `merchant_restock`。`customer_order` 與 `subscription` 的 `delivered` 維持終態，且不得增加店庫存。

**只有 `merchant_restock` 首次進入 `received` 增加店 `onHand`。** `delivered`／`received` 不直接倒退；誤操作使用新的更正／adjustment 紀錄。

### 3.10 美容券 `VoucherStatus`（與取消申請分開）

```text
issued → available | redeemed | expired
available → redeemed | expired
redeemed → cancelled   （僅 HQ 核准取消申請時）
expired / cancelled → （終態）
```

獨立的 `CancellationRequest`：

```text
pending → approved | rejected
```

- 申請的 `voucherId` 必須等於被取消券。
- 只有 `redeemed` 可由店家提出。
- HQ `approved`：不可變冪等 line；金額為正整數 200／250，方向 `merchant_owes_hq`；點數 +10。未鎖定直接 reversal；已鎖定進次期 adjustment。
- HQ `rejected`：券保持 `redeemed`；同樣使用 idempotency，重送不得再改狀態。
- 固定順序：① parse／驗證 actor allow-list 且必須是 HQ ② 驗 request identity（`request.voucherId === voucherId`、requestId 等）③ 驗 idempotency key ④ 查 existing result／比 fingerprint ⑤ 同內容回 duplicate ⑥ 無 existing 才驗 voucher＝`redeemed`、request＝`pending`。
- **duplicate approve／reject 每次都必須重驗 HQ**；`merchant_staff` 或未知 actor 即使同 key／fingerprint 也 throw。
- fingerprint 至少含 requestId、voucherId、redemptionId、decision、tier，以及會影響結果的必要欄位（settlement 路由、reason）。
- 新請求拒絕空／空白 idempotencyKey、requestId、voucherId、redemptionId、reason。
- 自然過期：`issued`／`available` → `expired`，**不退點**。

### 3.11 結算 `SettlementStatus`

```text
draft → reviewing | cancelled
reviewing → approved | draft
approved → paid
paid / cancelled → （終態）
```

命名釐清：

- `reviewing → draft`＝退回草稿，**不是**重開已核准結算。
- `draft`／`reviewing` 只能改結算**草稿 metadata**（備註、期間、審核意見）。
- **不可**改底層 sale／voucher facts（任何狀態都不行）。
- `approved` 的 lines／amounts 永久鎖。只允許 `approved → paid` 並寫付款 metadata。

---

## 4. 金額與數量分型

| 型別 | 用途 |
|------|------|
| `TwdInteger` | 非負安全整數台幣。adjustment／補貼 reversal 必須為**正整數** |
| `NonNegativeIntegerUnits` | 庫存／件數，不是錢 |
| `IntegerPercent` | 0–100 整數百分比 |

- 拒絕：NaN、Infinity、小數、字串、BigInt。
- 佣金：`Math.round(safeMul(實際成交, 百分比) / 100)`。乘法中間值或結果不安全 → throw。
- 月結：`sumSettlementCommissionSnapshots`，只加總，不重算。

---

## 5. 帳務方向（必須相反）

同一筆實際成交、同一 snapshot 率：

| 通道 | 方向 | 總部應付店家 | 店家應付總部 |
|------|------|--------------|--------------|
| 店家收款 | `merchant_owes_hq` | 0 | 成交 − 佣金 |
| Furmosa 代收（LINE／綠界） | `hq_owes_merchant` | 佣金 | 0 |

退款／沖銷用**原 channel + 原 rate snapshot**，方向相反、佣金回沖：

| 原通道 | 退款方向 | 回沖 |
|--------|----------|------|
| 店家收款 | `hq_owes_merchant` | 退款額 − 回沖佣金 |
| Furmosa 代收 | `merchant_owes_hq` | 回沖佣金 |

美容券核銷：固定補貼、佣金＝0、方向＝`hq_owes_merchant`、種類＝`voucher_fixed_subsidy`。
美容券核准取消：正整數面額 + 方向 `merchant_owes_hq`，禁止 signed amount 與 direction 雙重符號。

---

## 6. 美容券（不是商品折價券）

| 項目 | 值 |
|------|-----|
| 兌換 | 10 點 → 一張綁定店服務券 |
| 時區 | `Asia/Taipei`（無 DST） |
| 有效 | 發券時寫死 `expiresAt = issuedAt + 30×24h` |
| 可用 | `now < expiresAt` |
| 面額 | 每 10 點兌換的新券一律為 `standard_200`＝200。僅歷史券保留 `zhuwo_250`＝250。未知 tier throw |
| 使用 | 該次美容服務總額 **>** 券額 |
| 核銷後帳務 | Furmosa 欠店家固定券額；**不再**計普通佣金 |
| 取消 | 獨立 CancellationRequest；見 §3.10 |
| 過期 | 不退點 |

**正式店 ID＝O3，未定前禁止用店名「豬窩」判斷。**

---

## 7. 庫存原子效果

```text
available = onHand − reserved
```

每一步先驗：非負、available、且不超過 reserved（釋放／取貨）。

| 操作 | 效果 |
|------|------|
| `reserve` | `reserved += q` |
| `release`／`expire` | `reserved -= q` |
| `consume_pickup` | `onHand -= q` 且 `reserved -= q` |
| `consume_in_store` | `onHand -= q` |

冪等：`key → { fingerprint, result }`。
fingerprint ＝ server-resolved `inventoryAggregateId` ＋ op ＋ quantity（及必要 reference）。
**不可**依目前 onHand／reserved 判斷重試，也**不可**只用 `startsWith(op|qty)`。
同 key、同 aggregate／op／qty 回原 result；同 key 但 `aggregateId` 不同必須 throw，即使 op／qty 相同。
`inventoryAggregateId` 至少為 authoritative `merchantStockId`，可唯一代表 merchant＋product＋tier；client 值不可直接信任。
不是只用 `Set<string>`。
補貨：僅 `merchant_restock` 首次進入 `received` 增加 `onHand`；`delivered` 不入庫。

履約對庫存：`pending_payment → paid_reserved`＝reserve；`ready_for_pickup → picked_up`＝consume_pickup；已付款進入 `refund_pending`＝release。

---

## 8. 角色

| 動作 | 店員 | 店家（可提加減款） | HQ |
|------|------|-------------------|-----|
| 改佣金率 | 否 | 否 | 是 |
| 改底層 sale／voucher facts | 否 | 否 | 否 |
| 改結算草稿 metadata | 否 | 否 | 是（僅 draft／reviewing） |
| 重開已核准結算 | 否 | 否 | 否 |
| 寫付款 metadata（approved→paid） | 否 | 否 | 是 |
| 提出額外加減款 | 否 | 是 | 是 |
| 核准加減款 | 否 | 否 | 是 |
| 提出退款 | 是 | 是 | — |
| 核准／拒絕／完成退款 | 否 | 否 | 是 |
| 申請取消已核銷美容券 | 是 | 是 | — |
| 核准／拒絕取消美容券 | 否 | 否 | 是 |

---

## 9. Adjustment contract

已鎖結算的差異、或店家額外加減款，必須是新紀錄：

| 欄位 | 規則 |
|------|------|
| `amountTwd` | **正整數**；0／負數拒絕。方向只由 `direction` 表達 |
| `direction` | allow-list，未知 throw |
| `reference` | 必填 |
| `reason` | 必填 |
| `requestedBy`／`approvedBy` | actor allow-list；核准者必須是 HQ |
| `effectivePeriod` | 次期或指定期間 |
| `idempotencyKey` | 必填 |
| `kind` | allow-list：`merchant_proposed_adjustment` 或 `next_period_adjustment` |
| 期間 | 必須是有效 Date 且 start < end；Invalid Date／overflow 拒絕 |

---

## 10. 未付款失效 vs 已付款逾期未領

| 情境 | 規則 |
|------|------|
| 未付款 checkout／intent | 24 小時失效；不 reserve |
| 付款成功 | 才進 `paid_reserved` 並原子 reserve |
| 已付款待取逾期 | 不自動 expire／退款／釋放；顯示聯絡客服 |

退款庫存效果見 R11。runtime auth 尚未實作。

---

## 11. 與現況的差距（只記錄，不改 Production）

| 現況 | 本合約目標 |
|------|------------|
| 結算 `approved` 前仍可刪除（`paid` 才禁刪） | `approved` 起 lines／amounts 永久鎖定 |
| 佣金已可依商品規則使用不同百分比 | 正式規格為肉乾／一般零食 20%、凍乾 30%，允許 SKU 預設與店家 SKU 特約，但寄賣補貨不得逐單覆寫；按 line snapshot |
| 金額欄位多為 Float | 新財務真相只用整數台幣 |
| 美容券可用中文店名辨識豬窩 | 禁止；正式 ID 未決；未知 tier throw |
| 核銷不檢查服務總額 > 券額 | 必須嚴格大於 |
| 現有 HQ／POS runtime 未引用本模組 | **保持不引用** |

---

## 12. 可執行模組與本版限制

- `lib/pos/domain-contract.ts` — 唯一純函式實作
- `lib/pos/__tests__/domain-contract.test.ts` — targeted tests
- `lib/merchant-commission.ts`／`lib/merchant-auto-commission.ts` — 現有 20%／30% 與店家商品規則來源，仍須在下一工程工作包驗證是否完整符合本版商務方案優先序。

本次文件只修正規格矛盾。未完成 SKU 商務屬性、訂單快照、覆寫稽核與 runtime 驗證前，不得宣稱新商務方案已在正式 POS 生效。

禁止：新增 runtime import、改 schema／migration／package／middleware／routes／UI。
