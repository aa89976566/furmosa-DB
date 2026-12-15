# W2 正式佈景唯讀相容性核對｜2026-12-15

## 階段

W2 官網「本週優惠／手機商品列」單件加購留在原頁。只核對正式佈景並在雲端暫存目錄套用修補，沒有寫回 Shopify、發布、改折扣、改會員或改資料庫。

## 本輪基線

- furmosa-DB main：`4a640f3683318efe54b81b9e9add3307e47d1e9f`
- 會員分支：`476c372f0c0d81b80babe11069d06eb046c4d34b`
- W2 起點：`4469a46e2cd346c3ad035be1c1880c889254653f`
- furmosa-shopify-theme main：`6f6e52368662154713d620b4b7fe93d35f093e73`
- PR #763 已合併；目前 DB main 已另有後續提交，不可把舊分支直接部署。
- Shopify MAIN：`gid://shopify/OnlineStoreTheme/203888034169`（匠寵｜四欄首頁新版預覽）。
- Shopify 佈景與 GitHub theme repo 根目錄均無額外 AGENTS.md；本輪遵守 furmosa-DB 最新 AGENTS.md。

## 完成證據

1. 正式佈景確有兩個普通 POST 表單：
   - `form.fmw-buy`：本週優惠頁。
   - `form.fm-browse-quick`：手機商品列。
2. 兩表單目前未被 `fm-commerce.js` 攔截，因此原生提交會換頁。
3. 購物車設定為 `drawer`，`auto_open_cart_drawer` 未啟用；修補後留原頁並顯示既有 toast，不會強制打開抽屜。
4. 現行 `assets/fm-commerce.js` SHA-256：
   `c0d0d8cd27ab19ecf3a7d5758242dc9191cc3744a3be187d5cdb65aeaeb8e9eb`。
5. 在 Shopify 雲端暫存目錄套用 `weekly-inline-add.patch` 的等價變更，四個錨點各唯一命中：
   - addItems 簽名；
   - 回應狀態核對；
   - 加入商品 ID 核對；
   - 兩表單 submit 攔截。
6. 暫存差異只落在 addItems 與 submit listener；回購的 `location.assign(root + 'cart')`、特殊表單、訂閱與其他 handler 未改。
7. Shopify 回報 `pending: []`，正式佈景零待寫入檔案。

## 測試

- `node --test docs/fm-member/storefront/live-theme-compat.test.mjs`
- 5 過、0 敗、0 跳過。
- 既有隔離瀏覽器測試仍為 13 過，涵蓋 320／390／430／1160、重複送出、缺貨、斷線、錯誤回應與特殊表單；本輪沒有把真實 Shopify 或 LINE 請求送出。

## 未驗證

- 真實 LINE 內建瀏覽器安全區與實際渲染。
- 真實 Shopify `cart/add.js`、section refresh 與第三方應用互動。
- 正常付款頁與付款回呼。
- JavaScript 關閉時仍沿用原生換頁，這是預期 fallback，未改。

## 下一步

建立「未發布佈景」的私有驗收版本，僅加入這個修補；先做 Liquid／主題檢查及桌機、手機預覽，再驗「從 LINE 連結進站 → 加購 → 繼續看」。未取得明確發布指示前，不把版本設為 MAIN、不發布、不發訊息給顧客。
