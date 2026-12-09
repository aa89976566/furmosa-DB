# LINE Bot Simplification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace overlapping LINE Bot navigation with one six-entry menu while preserving silent compatibility for old buttons.

**Architecture:** Keep `canonical-intents.ts` and `parse-message.ts` as the compatibility boundary. Make `flex-hubs.ts` the only visible fallback menu renderer and remove obsolete roam/home renderers so old intents can only reach the canonical menu in `handle-event.ts`.

**Tech Stack:** TypeScript, Next.js, LINE Flex Messages, Node test runner

**Spec:** `docs/superpowers/specs/2026-12-09-line-bot-simplification-design.md`

## Global Constraints

- Visible navigation contains exactly: 線上購物、換罐計畫、會員中心、輸入序號、點數折價券、申請合作.
- Legacy labels remain parseable but must never render legacy cards.
- Do not change prices, points, coupons, payments, HQ/POS records, or Rich Menu geometry.
- Use test-first development for every behavior change.

## Review Focus

- A cached legacy Rich Menu button must reach the canonical menu instead of failing.
- The fallback main menu must not send a separate text message before its card.
- Guest and registered users must see the same six navigation labels.
- Member-center and refill builders must remain available and unchanged.
- No production import may restore a legacy roam/home renderer.

---

### Task 1: Single-message canonical fallback menu

**Files:**
- Modify: `lib/line/flex-hubs.ts`
- Modify: `lib/line/__tests__/main-menu-unified-flow.test.ts`

**Interfaces:**
- Consumes: `buildButtonMenuFlex` and the six existing message actions.
- Produces: `buildThreeWorldsMenuMessages(opts): LineReplyMessage[]` returning exactly one Flex message.

- [ ] **Step 1: Write the failing test** asserting one Flex message, the six exact labels, no old labels, and body copy embedded in the Flex contents.
- [ ] **Step 2: Run** `node --import tsx --test lib/line/__tests__/main-menu-unified-flow.test.ts` and verify the current two-message result fails.
- [ ] **Step 3: Change** `buildThreeWorldsMenuMessages` to return only the canonical Flex card and use `opts.body` as its subtitle.
- [ ] **Step 4: Run the focused test** and verify PASS.
- [ ] **Step 5: Commit** `fix(line): simplify fallback menu to one canonical card`.

### Task 2: Remove obsolete visible renderers, retain silent routing

**Files:**
- Modify: `lib/line/comic-menu.ts`
- Modify: `lib/line/flex-hubs.ts`
- Modify: `lib/line/line-copy.ts`
- Modify: `lib/line/__tests__/flex-menu.test.ts`
- Modify: `lib/line/__tests__/legacy-renderer-dead-code.test.ts`
- Modify: `lib/line/__tests__/parse-message.test.ts`

**Interfaces:**
- Consumes: legacy parsed kinds canonicalized by `canonicalizeParsedKind`.
- Produces: old labels routing to `main_menu` or `shop` without callable roam/home renderer exports.

- [ ] **Step 1: Write failing tests** proving old labels still parse and canonicalize, while obsolete renderer exports and legacy visible labels are absent.
- [ ] **Step 2: Run the focused LINE tests** and verify failures identify the remaining renderers/labels.
- [ ] **Step 3: Remove** obsolete roam/home renderer exports and unused visible label constants without changing the compatibility registry.
- [ ] **Step 4: Run focused LINE tests, TypeScript, and full `npm test`; verify all pass.
- [ ] **Step 5: Commit** `refactor(line): remove obsolete bot navigation renderers`.

### Task 3: Final production-scope verification

**Files:**
- Verify only; no production mutation.

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: review evidence that the branch changes only LINE presentation and compatibility routing.

- [ ] **Step 1: Run** `npm run typecheck`.
- [ ] **Step 2: Run** `npm test`.
- [ ] **Step 3: Run** `git diff --check` and inspect the complete diff for payment, HQ/POS, and database changes (expected none).
- [ ] **Step 4: Commit documentation updates if needed and prepare the branch for PR; do not merge or deploy without explicit approval.
