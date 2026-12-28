# FURMOSA LINE Bot Canonical Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 收斂 LINE Bot 的重複入口與舊卡片，讓所有文字、Rich Menu 與 postback 共用唯一功能意圖、會員資料與現有交易服務。

**Architecture:** 採 Strangler Fig 漸進遷移：先建立 canonical intent registry 與舊參數清洗 adapter，再讓 Webhook 與 postback 只呼叫標準 handlers/presenters。既有 Customer、Merchant/Store、RefillOrder、JarCode、PointLedger、Coupon、購物車、HQ 與 POS 服務維持不變；舊 renderer 在無 caller 前只保留相容轉接。

**Tech Stack:** TypeScript、Node test runner、Next.js 15、Prisma、LINE Messaging API／LIFF

**Spec:** `docs/superpowers/specs/2026-12-02-furmosa-line-bot-v2-design.md`

## Global Constraints

- 正式可見入口固定為：線上購物、換罐計畫、會員中心、輸入序號、點數折價券、申請合作。
- 系統自動判斷會員，不詢問是否註冊；已註冊會員不得再看到空白註冊表單。
- 不重做 PR #727 已驗證的換罐訂單、付款與防重底層。
- 不在 LINE presenter 或 LIFF 前端自行決定正式價格、點數、資格或庫存。
- 顧客畫面不得出現美容預約、一起野放、回家或其他舊版導航。
- LINE、HQ、POS 的合作店家只讀取同一 Merchant/Store 主檔；不得各自硬編店家資料。
- 所有行為改動先測試失敗，再實作通過；正式資料、合併及部署不在本計畫自動執行。

## Review Focus

- 舊 postback 夾帶店家 ID、SKU 或美容參數時，adapter 必須丟棄不可信參數，只保留功能意圖。
- LINE 重送或使用者連點時，不得重複建立會員、補綁店家、建立換罐訂單或發點。
- 已註冊但缺店家的會員只能進入補登提示，不得建立第二位會員或自行改店。
- LIFF 與 Webhook 必須讀取同一會員／店家狀態，不能各自維護會員判斷。
- 舊入口切換後仍須可回滾，但回滾選單也只能經 adapter 進入標準 handlers。

---

### Task 1: Canonical Intent Registry

**Files:**
- Create: `lib/line/canonical-intents.ts`
- Modify: `lib/line/parse-message.ts`
- Test: `lib/line/__tests__/canonical-intents.test.ts`
- Test: `lib/line/__tests__/parse-message.test.ts`

**Interfaces:**
- Consumes: raw LINE text and legacy parsed kinds.
- Produces: `CanonicalLineIntent`, `parseCanonicalLineIntent(raw: string)` and `canonicalizeParsedKind(kind)`.

- [ ] **Step 1: Write failing tests** proving the six public labels map to six canonical intents, legacy grooming maps to SHOP, legacy roam/home map to a safe canonical home intent, and raw legacy parameters cannot survive canonicalization.
- [ ] **Step 2: Run** `node --import tsx --test lib/line/__tests__/canonical-intents.test.ts lib/line/__tests__/parse-message.test.ts` and confirm failures are caused by the missing registry.
- [ ] **Step 3: Implement** a data-only registry and make `parse-message.ts` reuse it without changing business services.
- [ ] **Step 4: Run the focused tests** and confirm PASS.
- [ ] **Step 5: Commit** `feat: add canonical line intent registry`.

### Task 2: Legacy Entry Adapter and No-Render Contract

**Files:**
- Create: `lib/line/legacy-intent-adapter.ts`
- Modify: `lib/line/handle-event.ts`
- Modify: `lib/line/postback-actions.ts`
- Test: `lib/line/__tests__/legacy-intent-adapter.test.ts`
- Test: `lib/line/__tests__/line-routing-contract.test.ts`

**Interfaces:**
- Consumes: `CanonicalLineIntent` from Task 1 and raw legacy postback data.
- Produces: `adaptLegacyLineEntry(input): CanonicalLineIntentRequest` with sanitized parameters only.

- [ ] **Step 1: Write failing tests** for old comic/world/grooming entries, stale merchant/SKU parameters, unknown payloads, and the invariant that old renderers are not called by current Webhook routes.
- [ ] **Step 2: Run focused tests** and confirm the adapter/contract failures.
- [ ] **Step 3: Implement** the adapter; route old text and postbacks through canonical handlers while keeping old files available only for rollback compatibility.
- [ ] **Step 4: Run focused routing tests** and confirm PASS.
- [ ] **Step 5: Commit** `refactor: route legacy line entries through canonical intents`.

### Task 3: Shared Member Context

**Files:**
- Create: `lib/line/member-context.ts`
- Modify: `lib/line/handle-event.ts`
- Modify: `lib/line/postback-actions.ts`
- Modify: `lib/line/register-from-chat.ts`
- Test: `lib/line/__tests__/member-context.test.ts`
- Test: `lib/line/__tests__/member-routing-contract.test.ts`

**Interfaces:**
- Consumes: existing `findCustomerByLineUserId`, store attribution, point/coupon and preorder queries.
- Produces: `resolveLineMemberContext(lineUserId)` returning one of `guest`, `member_missing_store`, or `member_ready` plus the shared snapshot.

- [ ] **Step 1: Write failing tests** for guest, existing member, member missing store, duplicate requests and return-to-original-intent behavior.
- [ ] **Step 2: Run focused tests** and confirm failures are caused by duplicate/member-specific query paths.
- [ ] **Step 3: Implement** the shared resolver and replace repeated member branching in the affected handlers; do not move transaction writes into the resolver.
- [ ] **Step 4: Run focused member tests** and confirm PASS.
- [ ] **Step 5: Commit** `refactor: share line member context across entry points`.

### Task 4: Standard Presenters and Visible Legacy Removal

**Files:**
- Modify: `lib/line/flex-hubs.ts`
- Modify: `lib/line/line-copy.ts`
- Modify: `lib/line/session-leave.ts`
- Modify: `lib/line/reply-menu.ts`
- Test: `lib/line/__tests__/flex-menu.test.ts`
- Test: `lib/line/__tests__/rich-menu-config.test.ts`
- Test: `lib/line/__tests__/register-flow.test.ts`

**Interfaces:**
- Consumes: canonical intents and shared member context from Tasks 1–3.
- Produces: one standard presenter per public entry using the existing FURMOSA blue/yellow/cream tokens.

- [ ] **Step 1: Write failing tests** proving all public cards use standard labels/actions and contain no visible grooming, roam, home or four-grid navigation copy.
- [ ] **Step 2: Run focused presentation tests** and confirm the current legacy output causes failures.
- [ ] **Step 3: Update** the standard presenters and menu fallback; retain legacy aliases only in the adapter/session-exit compatibility layer.
- [ ] **Step 4: Run focused presentation tests** and confirm PASS.
- [ ] **Step 5: Commit** `refactor: unify visible line bot navigation`.

### Task 5: Dead-Code Proof and Full Verification

**Files:**
- Modify/Delete only legacy renderer files proven to have zero production callers.
- Create: `docs/line/legacy-entry-inventory.md`
- Test: `lib/line/__tests__/legacy-renderer-dead-code.test.ts`

**Interfaces:**
- Consumes: all canonical routes and presenters from Tasks 1–4.
- Produces: a keep/redirect/retire inventory and zero production imports of retired renderers.

- [ ] **Step 1: Write failing import/contract tests** that enumerate forbidden production imports and visible legacy copy.
- [ ] **Step 2: Run the contract test** and record every remaining caller.
- [ ] **Step 3: Remove only proven-dead renderer branches/assets** and document retained rollback adapters and reasons.
- [ ] **Step 4: Run** focused LINE tests, `npm run typecheck`, and the complete `npm test` suite.
- [ ] **Step 5: Run a fresh branch review and security diff scan**; fix only confirmed Critical/Important findings with RED→GREEN tests.
- [ ] **Step 6: Commit** `chore: retire duplicate line bot renderers`.

