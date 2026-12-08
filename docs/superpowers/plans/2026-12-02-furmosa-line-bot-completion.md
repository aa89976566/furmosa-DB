# FURMOSA LINE Bot Unified Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成「匠寵官方 LINE 混合式購物＋換罐計畫」，並讓 LINE、HQ、POS、商品、訂單、出貨與月底對帳使用同一套正確資料。

**Architecture:** 保留 PR #727 的換罐訂單核心，由 PR #728 建立單一會員感知的 LINE 入口；所有寫入都經現有後端服務驗證，不在 LINE 前端重複計算金額、點數或庫存。後續以小型 Draft PR 相依實作，每項自帶測試、回歸與驗收證據。

**Tech Stack:** Next.js 15、React 19、TypeScript、LINE Messaging API/LIFF、Prisma/PostgreSQL、Shopify、Railway、Vercel。

**Spec:** `docs/superpowers/specs/2026-12-02-furmosa-line-bot-v2-design.md`（主規格）、`docs/prompts/line-conversational-shopping-v1.md`、`docs/PLAN-liff-refill-payment.md`

## Global Constraints

- 使用繁體中文，品牌色為 FURMOSA 藍／黃／奶油白，LINE 卡片與 LIFF 視覺一致。
- 換罐價格只由後端決定：第一罐 NT$129；帶空罐換新罐 NT$99。
- 換罐口味只有棒棒牛、菜菜雞、脆脆鴨；菜菜雞包含鴨喉嚨。
- 每瓶新罐（包含第一罐與續罐）的 8 位序號驗證成功才累積 1 點；10 點兌換 NT$200 原綁定店家折價券。
- 已註冊會員不得再看到空白註冊表單；未註冊者不得看到虛假會員資料。
- 店家綁定必須寫入現有會員資料，更換店家只能由原店或 HQ 處理。
- 不恢復美容預約，不建立匠寵並未提供的服務。
- 不修改正式資料、SKU、價格、庫存、點數或歷史紀錄，除非另有明確核准。
- 可自動實作、測試、提交、push 與建立 Draft PR；轉 Ready、合併、部署、變更 schema 或正式資料前必須停下等待核准。

## Review Focus

- LINE 同一帳號重複點註冊：必須顯示現有會員資料，不得新增重複會員。
- 舊 Rich Menu 「預約美容」事件：必須安全導向現行功能，不得進入已移除流程。
- 重複 webhook、重複付款回傳、過期按鈕：不得重複建單、重複入點或錯誤取消。
- 跨店資料：POS 只能看到本店完成過換罐的會員與本店訂單。
- Shopify、LINE、付款或資料庫短暫異常：必須給可重試訊息，不得顯示錯誤價格或丟失購物車。

---

## 自動任務清單

### Task 0: 建立安全基線

**Files:** PR #727、PR #728，不再重做。

- [x] PR #727 換罐核心：會員綁定店家、三款產品、第一罐／續罐、線上付款、HQ/POS 預購品項。
- [x] PR #727 官方安全掃描 40/40 檔案、0 findings。
- [x] PR #728 會員感知入口、主要美容入口移除、舊選單相容基線。
- [x] PR #728 LINE 測試 247/247 通過。

### Task 1: 統一六入口與會員自動分流

**Files:** `lib/line/rich-menu-config.ts`, `lib/line/flex-hubs.ts`, `lib/line/comic-menu.ts`, `lib/line/parse-message.ts`, `lib/line/handle-event.ts`, `lib/line/postback-actions.ts`, `app/liff/register/register-client.tsx`, `public/line/rich-menu-shop-refill.*`, `lib/line/__tests__/`

- [ ] 將 Rich Menu、備援首頁與說明統一為：線上購物、換罐計畫、會員中心、輸入序號、點數折價券、申請合作。
- [ ] 「問問匠寵」「一起野放」只保留文字相容，不再佔正式 Rich Menu。
- [x] 新增 webhook 層的已註冊／未註冊雙路徑契約測試。
- [ ] 新增「重複點開戶不產生第二筆會員」的服務測試。
- [ ] 確認新會員必選合作店家，已會員顯示毛孩、店家、點數、預購與券。
- [ ] 完成通用 return intent：開戶後回到序號、預購、會員中心或點數券原入口。
- [x] 執行 LINE 會員與 LIFF 註冊回歸（247/247），通過後提交。

### Task 2: 統一換罐說明與導覽

**Files:** `lib/jar-exchange/refill-plan-content.ts`, `lib/line/refill-intro-flex.ts`, `lib/line/flex-hubs.ts`, `public/line/refill/`

- [ ] 用真實三罐照片顯示棒棒牛、菜菜雞、脆脆鴨。
- [ ] 同一張說明卡清楚呈現 NT$129、空罐續罐 NT$99、每瓶新罐輸入序號後 1 點、10 點換 NT$200。
- [ ] 產品內容與製作方式使用同一正式文案，不讓 LINE、HQ、POS 各寫一份。
- [ ] 棒棒牛、菜菜雞、脆脆鴨顯示「預訂製作／依合作店供應」，不以一般庫存零誤判售罄。
- [ ] 導覽順序固定為：什麼是換罐 → 會員分流 → 線上預購 → 輸入序號 → 查點數／兌換。
- [ ] 執行文案一致性與 Flex 格式測試，通過後提交。

### Task 3: 完成換罐預購與付款路徑

**Files:** `app/liff/refill/`, `app/api/refill/`, `lib/refill/`, `lib/payments/ecpay/`

- [ ] 未註冊引導開戶；已註冊自動使用綁定店家。
- [ ] 先選「第一罐／帶空罐換罐」，再選口味，最後由後端計算價格。
- [ ] 只提供線上付款；付款成功後狀態為「等待到店領取」。
- [ ] 重複點擊、過期回傳與重複付款不得重複建單或收款。
- [ ] 執行金額、訂單狀態、支付幂等與失敗重試測試，通過後提交。

### Task 4: 完成序號、點數與原店券

**Files:** `lib/jar-exchange/redeem-code.ts`, `lib/jar-exchange/stats.ts`, `lib/coupons/`, `lib/line/member-dashboard.ts`

- [ ] 只有屬於該會員的新罐 8 位序號可首次入點，第一罐與續罐都為 1 點。
- [ ] 重複、錯誤、已使用或屬於別人的序號不入點。
- [ ] 10 點兌換 NT$200 券，券只限會員原綁定店家。
- [ ] 新券停止 NT$250 店家特例；歷史 NT$250 券保留原值和既有流水。
- [ ] 一個月效期、防重與流水不可覆寫必須有測試。
- [ ] 執行會員儀表板、點數與券回歸，通過後提交。

### Task 5: 完成 LINE 混合式購物

**Files:** `lib/line/shop-catalog.ts`, `lib/line/shop-flex.ts`, `lib/line/shop-checkout.ts`, Shopify 商品讀取層

- [ ] 線上購物先問類別：零食、玩具、禮品、生活用品、全部。
- [ ] 產品卡使用 Shopify 真實圖片、名稱、規格、價格、庫存狀態與介紹。
- [ ] 點商品先看詳情，再選規格、數量並加入購物車；購物車可增減、刪除、取消結帳。
- [ ] 購物車可清空；結帳前重新驗證 Shopify 規格、價格與可售狀態。
- [ ] 滿 NT$1,199 宅配免運；未滿使用 7-ELEVEN 並加 NT$60。
- [ ] 第一版 7-ELEVEN 收門市名稱與店號並由 HQ 核對，不建立未核准的第三方門市整合。
- [ ] 收件資料、付款回報與重複操作保護都在 LINE 對話中完成。
- [ ] 執行購物車、運費邊界、結帳中斷與 Shopify 異常回歸，通過後提交。

### Task 6: 串接 HQ 與 POS

**Files:** `app/pos/refill/`, `app/api/merchant/refill-orders/`, `lib/refill/merchant*.ts`, HQ 會員／訂單／出貨頁面

- [ ] POS「換罐訂單」只顯示本店已付款預購；「換罐會員」只顯示本店完成過換罐的會員，不建立待服務名單。
- [ ] 店員可驗證空罐、分配新罐序號、確認實際交付口味並完成領取。
- [ ] 實際交付完成前不入點；客人輸入新罐序號後才入點。
- [ ] HQ 可看會員、綁定店家、預購品項、付款、領取、點數與券。
- [ ] 跨店權限、來源分類與狀態轉移測試通過後提交。

### Task 7: 統一收入認列、退款與不可覆寫流水

**Files:** 現有訂單、付款、退款、運費、點數、券與月底對帳模組。

- [ ] 清楚分類線上購物、寄賣、進貨、換罐計畫、運費與退款。
- [ ] 換罐預購付款快照是唯一收入來源；POS 領取只更新交付，序號核銷只加點，不再衍生第二筆商品售價收入。
- [ ] 已付款、已領取、退款、點數與券使用以追加流水記錄，不覆寫歷史。
- [ ] 未付款可由顧客取消；已付款未領取由 HQ 退款；已領取只允許 HQ 追加例外調整。
- [ ] 以新罐序號連結預購訂單、POS 交付與點數流水，供 HQ 對帳追溯。
- [ ] 月底店家報表可對回原訂單、付款、店家與會員。
- [ ] 此項如需 schema 或 migration，先產出設計與影響報告，停下等待核准。

### Task 8: 手機版、電腦版與容錯驗收

**Files:** `e2e/` 與各 LINE/LIFF 契約測試。

- [ ] 未註冊、已註冊、第一罐、帶空罐、序號、點數、券各完成一次端到端驗收。
- [ ] LINE 手機版與電腦版皆可完成購物、購物車、結帳、註冊與換罐。
- [ ] 斷線、重整、重複點擊、過期按鈕、Shopify 失敗與付款回傳延遲皆有安全提示。
- [ ] 確認沒有美容預約、鯨禧或其他非匠寵內容殘留。
- [ ] 保存驗收截圖、測試報告與已知限制。

### Task 9: 安全掃描與 Preview 交付

**Files:** 所有本計畫 Draft PR 的不可變更 diff。

- [ ] 全套測試、TypeScript、Prisma 驗證、建置與部署契約通過。
- [ ] 對最終 diff 執行 Codex Security，覆蓋率必須完整，不以中斷掃描宣稱通過。
- [ ] Preview 端到端驗收完成，正式環境不動。
- [ ] 整理 PR 依賴、合併順序、migration 順序、回滾方案與正式驗收清單。
- [ ] 回報 `READY_FOR_REVIEW`，停下等待轉 Ready／合併／部署核准。

## 自動執行規則

1. 只執行清單中尚未完成的最前一項，不跳過依賴。
2. 每項先寫失敗測試，再實作、回歸、提交。
3. 無實質變化時保持安靜；只在完成、失敗、發現資料風險或需決策時通知。
4. 已通過的功能不重寫，不為了整理而整理。
5. 遇到正式資料、schema/migration、第三方帳號權限、轉 Ready、合併或部署就停下；其餘自動繼續。
6. 每一批都記錄 commit、測試結果、變更檔案與尚未完成項目。

## 合併順序（目前）

1. PR #727 `codex/refill-preorder-products` → `main`
2. PR #728 `codex/line-bot-unified-flow` → PR #727 branch
3. 後續 Draft PR 依上述任務順序串接
4. 全部 Preview 驗收後，才提供一次性合併與部署建議
