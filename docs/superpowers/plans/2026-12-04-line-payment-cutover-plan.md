# LINE 付款時間與財務起算點 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 讓一般 LINE 訂單保存可靠付款時間，並讓唯讀財務核對只檢查正式起算點後的交易，不把舊訂單誤報為缺漏。

**Architecture:** 在既有 `Order` 增加可空的 `paidAt`，只在第一次由未付款轉成已付款時寫入，退款或後續編輯不得覆寫。核對工具要求明確的 `FINANCIAL_LEDGER_CUTOVER_AT`，一般 LINE 訂單依 `paidAt`、換罐依 `PaymentOrder.paidAt`、流水依 `occurredAt` 使用同一個起算點。

**Tech Stack:** Next.js 14、TypeScript、Prisma、PostgreSQL、Node test runner

**Spec:** `docs/superpowers/plans/2026-12-04-unified-financial-ledger-migration-design.md`

## Global Constraints

- 只允許 additive schema 變更，不刪欄位、不回填、不猜測歷史付款時間。
- migration、正式環境變數與正式部署必須另行核准；本計畫本身不執行任何資料寫入。
- `paidAt` 第一次寫入後不可因退款、取消或重複按鈕而改寫。
- 核對工具維持永久唯讀，只能執行 `SELECT`。
- `FINANCIAL_LEDGER_CUTOVER_AT` 必須是含時區的 ISO 8601；缺少或無效時，嚴格核對必須拒絕執行。
- Preview 與 Production 必須分別設定自己的起算時間，不能共用猜測值。

## Review Focus

- 起算日前建立、起算日後付款的 LINE 訂單必須納入核對。
- 起算日前已付款的舊訂單不得被誤報為缺漏。
- 重複點擊「已付款」不得改寫第一次 `paidAt` 或產生第二筆流水。
- 退款不得清除原始付款時間；退款另以沖銷事件處理。
- 時區不明或無效的起算值必須 fail closed，不能默認主機時區。

---

### Task 1: 新增一般訂單付款時間

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261204160000_add_order_paid_at/migration.sql`
- Test: `lib/finance/__tests__/order-paid-at-schema.test.ts`

**Interfaces:**
- Produces: `Order.paidAt: Date | null` 對應資料庫 `paid_at timestamptz NULL`

- [ ] **Step 1: 先寫失敗測試**，確認 Prisma model 有 `paidAt DateTime? @map("paid_at")`，migration 只新增 nullable 欄位與必要索引，沒有 update/backfill/delete。
- [ ] **Step 2: 執行測試並確認因欄位與 migration 不存在而失敗。**
- [ ] **Step 3: 加入最小 additive schema 與 migration。** 不設定預設值，不以 `createdAt`、`orderedAt` 或 `updatedAt` 回填。
- [ ] **Step 4: 執行 schema 測試與 `prisma validate`。**
- [ ] **Step 5: 提交獨立 commit。**

### Task 2: 第一次確認付款時鎖定 paidAt

**Files:**
- Modify: `app/(main)/orders/actions.ts`
- Modify: `lib/orders/line-shop-handoff.ts`
- Test: `lib/orders/__tests__/line-shop-handoff.test.ts`
- Test: `lib/orders/__tests__/line-payment-ledger-wiring.test.ts`

**Interfaces:**
- Consumes: `Order.paidAt`
- Produces: 付款更新資料在 `currentPaidAt === null && next === 'paid'` 時加入 `paidAt: now`；其餘狀態保留原值

- [ ] **Step 1: 先寫失敗測試**，涵蓋第一次付款、重複付款、退款後狀態及起算日前建立但之後付款。
- [ ] **Step 2: 執行測試，確認現有規劃函式沒有保存付款時間。**
- [ ] **Step 3: 讓付款規劃函式接收伺服器產生的 `now`，只在第一次付款時寫入。** 流水 `occurredAt` 必須使用同一個 `now`。
- [ ] **Step 4: 執行 LINE 付款、出貨防重及完整 orders 測試。**
- [ ] **Step 5: 提交獨立 commit。**

### Task 3: 嚴格解析正式起算點

**Files:**
- Create: `lib/finance/financial-ledger-cutover.ts`
- Create: `lib/finance/__tests__/financial-ledger-cutover.test.ts`
- Modify: `.env.example`

**Interfaces:**
- Produces: `parseFinancialLedgerCutover(value: string | undefined): Date`
- Throws: 缺少、無效、沒有明確時區、或非標準 ISO 8601

- [ ] **Step 1: 先寫失敗測試**，涵蓋 UTC、正負時區、空白、日期但無時區及無效日期。
- [ ] **Step 2: 執行測試，確認解析器尚不存在。**
- [ ] **Step 3: 實作最小 fail-closed 解析器。** 不使用主機預設時區補值。
- [ ] **Step 4: 執行解析器測試與 typecheck。**
- [ ] **Step 5: 提交獨立 commit。**

### Task 4: 唯讀核對套用同一起算點

**Files:**
- Modify: `scripts/reconcile-financial-events.ts`
- Modify: `lib/finance/__tests__/reconcile-financial-events-script.test.ts`
- Modify: `lib/finance/__tests__/reconcile-financial-events.test.ts`

**Interfaces:**
- Consumes: `parseFinancialLedgerCutover(process.env.FINANCIAL_LEDGER_CUTOVER_AT)`
- Produces: 報告包含 `cutoverAt`，只納入起算點後的 LINE `Order.paidAt`、換罐 `PaymentOrder.paidAt` 與 `FinancialEvent.occurredAt`

- [ ] **Step 1: 先寫失敗測試**，確認 SQL 使用三個可靠時間欄位，且報告公開 `cutoverAt`。
- [ ] **Step 2: 執行測試，確認目前腳本會掃描全部歷史資料而失敗。**
- [ ] **Step 3: 在唯讀 SQL 加入起算條件。** 一般 LINE 訂單不得改用 `orderedAt`、`createdAt` 或 `updatedAt`。
- [ ] **Step 4: 執行 finance 測試，並以無效起算值確認工具拒絕執行。**
- [ ] **Step 5: 提交獨立 commit。**

### Task 5: Preview migration 與端到端驗收（需另行核准）

**Files:**
- No repository code changes unless test evidence requires a correction.

**Interfaces:**
- Consumes: 已核准 migration、Preview 專用 `FINANCIAL_LEDGER_CUTOVER_AT`、Preview 專用 `FINANCIAL_LEDGER_DUAL_WRITE=1`
- Produces: 一張含商品、運費、付款與出貨的隔離測試訂單及唯讀核對報告

- [ ] **Step 1: 驗證 Preview 資料庫與正式資料庫完全隔離。**
- [ ] **Step 2: 套用精確 migration，核對 checksum；不得執行其他 pending migration。**
- [ ] **Step 3: 設定 Preview 起算時間後才啟用雙寫。**
- [ ] **Step 4: 建立起算日前、起算日後及跨起算點付款三種隔離測試資料。**
- [ ] **Step 5: 驗證核對只報真正缺漏，並測試重複付款不重複入帳。**
- [ ] **Step 6: 將 Preview 雙寫恢復為 `0`，建立回復部署並保存報告。**

## 明確不包含

- 不回填任何歷史 `paidAt`。
- 不自動選擇正式起算日期。
- 不在本計畫中啟用 Production 雙寫或切換月底報表。
- 不把退款、寄賣、進貨與運費事件混入本次付款時間小任務。
