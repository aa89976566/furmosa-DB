# Shopify Ajax Cart 免跳轉加購驗收契約

更新日期：2026-12-15  
適用範圍：匠寵 Shopify 未發布佈景主題草稿  
關聯：furmosa-DB PR #769

## 目標

顧客從商品頁、首頁快速加購或本週優惠卡片加入商品後，留在原位置繼續選購。畫面顯示「已加入，可繼續選購」，同步購物車數量與抽屜，最後才由顧客主動前往結帳。

## 目前狀態與邊界

- 正式首頁可見本週優惠與快速加購「＋」按鈕。
- GitHub Theme `main` 落後正式商店；開放 PR #6 也明確禁止整份覆蓋遠端整合主版。
- Shopify Admin 已連線；正式 MAIN Theme `203888034169` 已保存未發布版本，只有獲得明確批准後才可發布。
- 不改 Shopify 折扣、訂單、付款、會員與正式資料。
- 正式發佈前必須先從目前未發布的遠端整合主版取回最新檔案，逐檔套用並建立獨立 Theme PR。

## 實作契約

### 原生表單退路

- 保留既有商品表單的 `action`、`method`、variant 與 quantity 欄位。
- JavaScript 未載入、初始化失敗或瀏覽器不支援時，原生表單仍可正常加入購物車。
- Ajax 請求送出後若結果不明，不得自動再次送出原生表單，避免商品被加入兩次。
- 結果不明時保留表單，顯示可操作的「改用一般方式加入」按鈕，由顧客決定是否重試。

### Ajax Cart

- 使用商店 root-aware 的 Shopify Ajax Cart `cart/add.js`。
- 以現有商品表單資料送出，不從畫面文字重算 variant、數量或價格。
- 同一表單請求進行中必須鎖定，重複點擊只能產生一個加購請求。
- Shopify 回傳 4xx 時顯示回傳錯誤，不自動重試。
- 成功後不得更動 `location`、不得重設商品選項、不得捲到頁首。

### 購物車狀態

- 優先以 bundled section rendering 更新現有購物車抽屜與 cart icon section。
- 若 section 回傳缺漏，但加購本身已成功，改讀 `cart.js` 更新數量，不得再次加購。
- 沿用佈景主題既有抽屜事件與元件，不建立第二套購物車狀態。
- 成功狀態必須顯示「已加入，可繼續選購」。
- 抽屜可依既有設計開啟；不得導向 `/cart`。

### 無障礙與操作回饋

- 成功與錯誤訊息放在 `role="status"`、`aria-live="polite"`、`aria-atomic="true"` 的區域。
- 加購中按鈕設為 disabled 與 `aria-busy="true"`，完成後恢復。
- 成功後焦點留在原按鈕或原商品卡，不強制移入抽屜。
- 手機與桌機都需保留送出前捲動位置，允許誤差不超過 2 px。

## 可重現驗收矩陣

| 情境 | 操作 | 必須成立 |
| --- | --- | --- |
| 商品頁成功 | 加入一個有效規格 | 只呼叫一次 `cart/add.js`；網址不變；捲動誤差 ≤ 2 px；顯示成功文字 |
| 首頁快速加購 | 點商品卡「＋」 | 原卡片位置不變；購物車數量增加；抽屜或 icon 更新 |
| 重複點擊 | 連點同一按鈕五次 | 請求進行中只有一次 POST；按鈕恢復後才可再次加購 |
| 無 JavaScript | 停用 JavaScript 後送出 | 原生 Shopify 表單仍可加入購物車 |
| Shopify 422 | 加入售罄或無效規格 | 顯示可讀錯誤；不導頁；不自動重試；按鈕恢復 |
| 網路結果不明 | POST 後中斷回應 | 不自動第二次加購；保留原生表單與手動退路 |
| Section 缺漏 | 加購成功但抽屜 section 缺失 | 以 `cart.js` 更新數量；不重送商品 |
| 無障礙 | 使用鍵盤與讀屏加購 | live region 宣告結果；焦點不遺失；按鈕忙碌狀態正確 |
| 多規格商品 | 切換規格後加購 | 送出當下選中的 variant；不使用舊 variant |
| 連續選購 | 成功後加入另一商品 | 保持原頁；兩次明確操作各增加一次；最後購物車正確 |

## 金額與跨系統回歸閘門

Theme 不自行計算五包九折；折扣金額以 Shopify 與伺服器端規則為準。每次 Theme 實作後仍須執行 PR #769 的回歸測試：

- 4 包不折扣，5 包開始九折。
- 九折後商品小計與顯示折抵一致。
- NT$1,199 免運門檻依折後商品小計判斷。
- HQ 訂單品項小計、折扣與 LINE 購物車總額一致。
- 同商品重複點擊合併數量，不產生重複列。
- 舊 LINE 商品卡會更新為最新本週優惠卡。
- 未綁 HQ 規格停止建單並列出商品。
- 可恢復錯誤提供客服退路；非預期內部錯誤維持拋出。


## 正式站基線（2026-12-15）

測試頁：`/products/chicken-fillet?variant=56882074452345`  
操作：點擊「加入購物車｜$165」一次；僅變更測試瀏覽器的購物車 session，未進入結帳、未建立訂單。

| 檢查項目 | 實測結果 | 判定 |
| --- | --- | --- |
| 保留商品頁 | 操作前後 URL 完全相同 | 通過 |
| 購物車數量 | Header 數量 2 → 3 | 通過 |
| 購物車抽屜 | 加購後開啟，顯示新增的嚎大大雞霸 | 通過 |
| 無障礙宣告 | 可見 `aria-live="polite"`：「已加入購物車｜目前共 3 件商品」及 `role="status"`：「已加入購物車」 | 通過 |
| 指定成功文案 | 畫面沒有「可繼續選購」 | 未通過 |
| 捲動位置 | 本次操作前後皆為 0 px | 僅確認未跳頁；仍須用非零捲動位置驗收 |
| 重複點擊／單一 POST | 本次只操作一次，未擷取 Network | 待 Theme 預覽驗收 |

最小修正：沿用現有 Ajax 加購、抽屜更新與 live region，不重寫購物車流程；只把成功訊息統一為「已加入，可繼續選購」，並在未發布 Theme 預覽補測非零捲動位置與單一 POST。


### 首頁快速加購（非零捲動位置）

測試頁：首頁 `/`  
測試商品：「匠寵嚴選｜GranataPet 葛蕾特 精緻食光貓主食罐 200g」  
操作：在 `scrollY=4680` 點擊商品卡「＋」一次；僅變更測試瀏覽器的購物車 session，未進入結帳、未建立訂單。

| 檢查項目 | 實測結果 | 判定 |
| --- | --- | --- |
| 商品加入購物車 | Header 數量 3 → 4 | 通過 |
| 保留首頁 | URL 由 `/` 變為 `/cart` | 未通過 |
| 保留捲動位置 | `scrollY` 4680 → 0 | 未通過 |
| 抽屜／icon 更新 | 未留在首頁，改載入完整購物車頁 | 未通過 |
| 無障礙 live region | 跳轉後僅見門檻與配送訊息，沒有本次成功宣告 | 未通過 |
| 指定成功文案 | 沒有「已加入，可繼續選購」 | 未通過 |

正式首頁的「加入成功」不能視為 Ajax Cart 驗收通過；目前事件仍採整頁導向。最小修正應先攔截首頁單一規格快速加購，改送 root-aware `cart/add.js`，沿用現有抽屜與 cart icon section，成功後不改 `location` 或 `scrollY`；多規格連結與 JavaScript 失敗時保留現有原生導頁退路。

## 未發布 Theme 實作（2026-12-15）

- Theme：`匠寵｜四欄首頁新版預覽`，ID `203888034169`（目前 MAIN）。
- Shopify Theme 歷史版本：`7c23354534c90ed861e93ee2aff5694924c98778`。
- 狀態：4 個檔案皆為 `awaitingPublish`，沒有呼叫 publish，正式顧客頁面未改變。
- 檔案：`assets/fm-commerce.js`、`snippets/fm-commerce-shell.liquid`、`locales/zh-TW.json`、`locales/en.default.json`。
- 首頁單一規格快速加購攔截原生 submit，使用既有 root-aware `cart/add.js`、`cart.js`、CartAddEvent、抽屜與 icon 更新。
- 成功訊息統一為「已加入，可繼續選購」；新增元件級 `aria-live="polite"` 與 `aria-atomic="true"`。
- 加購進行中鎖定；已知 4xx 與網路結果不明皆不自動重送，下一次明確點擊才使用保留的原生表單。
- JavaScript 未載入時，原本的 `action={{ routes.cart_add_url }}` 與 POST 表單仍可直接工作。
- Shopify Liquid 驗證：2/2 檔通過；Node 語法檢查通過。
- 自動行為測試：5/5 通過（成功不導頁、422 退路、網路不明退路、重複點擊鎖定、無 location/scroll 變更）。
- 手機 390 px 未發布 Theme 渲染完成，首頁快速加購按鈕與版面正常；互動 Network 證據仍須在發布前預覽驗收。


## 未發布 Theme 互動驗收阻擋（2026-12-15）

測試頁：未發布 Theme 預覽首頁 `/`（預覽列顯示「匠寵｜四欄首頁新版預覽」）  
測試商品：「菜菜雞｜單支小禮包」；操作前 `scrollY=1872`，只點擊一次，未進入結帳、未建立訂單。

| 檢查項目 | 實測結果 | 判定 |
| --- | --- | --- |
| 保留首頁 | URL 由 `/` 變為 `/cart` | 未通過 |
| 保留捲動位置 | `scrollY` 由 1872 歸零 | 未通過 |
| 指定成功文案 | 未顯示「已加入，可繼續選購」 | 未通過 |
| live region／抽屜 | 因整頁導向，未在原頁更新 | 未通過 |
| 單次操作 | 商品只增加 1 件，沒有第二次送出跡象 | 通過 |
| 原生表單 | POST `/cart/add` 可加入商品，但會整頁導向 | 僅退路可用 |

實際 DOM 根因：`form.fm-browse-quick` 的 `action=/cart/add` 與 `method=post` 還在，但隱藏欄位 `name=id`、`name=quantity` 的值都是空字串；同一卡片的商品連結仍帶有有效 `?variant=65334426239353`。既有 Ajax 攔截器沒有有效 variant 可送，因此未攔截原生 submit。

最小修補規格：

1. Liquid 必須為單一可售規格卡輸出有效 variant ID 與 `quantity=1`，確保無 JavaScript 時原生退路也完整。
2. Ajax 攔截器送出前若表單 ID 為空，只能從同一張 `.fm-browse-menu-card` 的 canonical 商品連結讀取純數字 `variant`；不得從商品文字、價格或其他卡片猜測。
3. 找不到唯一有效 variant 時不得 `preventDefault`，保留原生導頁退路；多規格卡仍走「選擇規格」。
4. 新增執行期回歸案例：空白 hidden input＋同卡有效 variant 連結必須只送出一次 Ajax；缺連結／非數字 variant 必須不攔截。
5. 修補後重跑桌機、手機與 LINE WebView：URL、scrollY、購物車數量／抽屜、成功 live region、連點鎖定與無 JavaScript 退路。

此結果推翻「未發布 Theme 首頁 Ajax Cart 已可發布」的判定；在以上修補與互動重驗通過前，Theme 發布閘門維持關閉。


## 舊卡動態快速加購修補（2026-12-15）

- Theme 歷史版本：`99ab9d5cc78884771eb0f74bd3d79a00395ed0b5`，仍為 `awaitingPublish`，沒有呼叫 publish。
- 本輪只改 `assets/fm-commerce.js`；既有 Liquid 已正確輸出 `variant.id` 與 `quantity=1`，不重寫商品卡。
- 快速加購改用文件層 submit 事件委派，涵蓋資產初始化後才插入的舊商品卡。
- 若 hidden id／quantity 變空，只接受同一張 `.fm-browse-menu-card` 唯一、純數字的 canonical `?variant=`；缺失、非數字、歧義或非 1 數量時，在 `preventDefault` 前退出，保留 Shopify 原生表單退路。
- exact Theme asset 已通過 Node 語法檢查；解析器回歸 9/9、靜態退路順序 2/2。
- Theme 待發布版本桌機 1440 px、手機 390 px 均可渲染；未觀察到本次 JavaScript 修補造成的版面退化。
- Chrome 連線本輪不可用，無法取得登入中的 Claude 或互動式 Theme Network 證據；未假裝完成外部審查。
- 發布閘門仍關閉：必須補桌機、手機與 LINE WebView 實際點擊，確認 URL、scrollY、單一 POST、購物車數量／抽屜與「已加入，可繼續選購」live region。


## 發佈前必要證據

- 未發布 Theme 預覽網址與 Theme ID。
- 變更檔案清單及與遠端整合主版的逐檔差異。
- 桌機與手機各一輪以上矩陣結果。
- Network 證據：成功操作沒有 document navigation，且每次操作只有一個 cart add POST。
- Theme Check／Liquid 驗證通過。
- PR #769 最新 CI 維持通過。
- 未經明確批准，不合併、不發布 MAIN Theme。

## Claude evaluator 提示

<goal>
讓匠寵顧客在 Shopify 商品頁與首頁快速加購後留在原位置，更新購物車狀態並繼續逛，最後才一次結帳。
</goal>

<current_state>
LINE 原生購物車與五包九折在 furmosa-DB PR #769，CI 已通過但尚未合併。Shopify 已保存未發布 Theme 版本 99ab9d5，修補動態舊卡與空白規格回復，但尚未完成桌機、手機與 LINE WebView 互動重驗。
</current_state>

<constraints>
不分享密鑰、顧客、訂單或付款資料。不修改正式資料。不自行合併或發布正式 Theme。必須保留原生表單退路、避免重複加購、保留捲動與焦點，並以可重現測試驗證。
</constraints>

<acceptance_tests>
請以本文件「可重現驗收矩陣」與「金額與跨系統回歸閘門」逐項檢查。
</acceptance_tests>

<questions>
請回傳：一、阻力排序；二、風險；三、可驗證建議；四、反例；五、最小改動方案。特別檢查 Ajax 已成功但 section 更新失敗時，是否可能因 fallback 再加購一次。
</questions>

## 依據

- [Shopify：Use the Section Rendering API for dynamic updates](https://shopify.dev/docs/storefronts/themes/best-practices/performance/use-section-rendering-api)
- Shopify Ajax Cart API 的 bundled section rendering 應與佈景主題既有 drawer/icon section 共用，避免整頁重新載入。


## 保存版本 CDN 實測（2026-12-15 18:22 UTC）

- 預覽網址帶入 Theme ID 與版本 ID `99ab9d5cc78884771eb0f74bd3d79a00395ed0b5`；預覽列確認為「匠寵｜四欄首頁新版預覽」。
- 測試商品：「菜菜雞｜單支小禮包」。只點擊一次；購物車件數 6 → 7、該商品數量 2 → 3，未進結帳、未建立訂單。
- 操作後仍由首頁導向 `/cart`，沒有原頁抽屜更新，也沒有「已加入，可繼續選購」live region；互動驗收未通過。
- Theme 編輯來源的 `assets/fm-commerce.js` 含 `form.fm-browse-quick` 文件層 submit 委派；但該預覽實際下載的 CDN 資產 `v=54635974095449434561796354219` 不含此處理器。
- 判定：此輪不是 Ajax resolver 邏輯失敗，而是保存版本預覽仍提供舊 CDN 資產。瀏覽器 console 沒有主題腳本例外。
- 發布閘門維持關閉。下一步先重新保存單一資產，確認新 CDN hash 內含事件委派，再重做桌機點擊；成功後才進手機與 LINE WebView。

## CDN 強制重存重驗（2026-12-15 19:25 UTC）

- Shopify MAIN Theme 已另存未發布歷史版本 `5bcb2e448372127e894b29e29de6afca66bdc312`；沒有發布正式佈景主題。
- Theme 來源 `assets/fm-commerce.js` 已加入 `shell.dataset.ajaxCart = 'ready'` 執行標記，來源雜湊為 `e839eb3f…d7b0be7`。
- 精確預覽網址顯示正確 Theme 預覽列，但瀏覽器仍載入舊資產 `fm-commerce.js?v=54635974095449434561796354219`。
- 頁面 `#fm-commerce.dataset.ajaxCart` 實測為空，證明新版來源未在預覽執行；瀏覽器未觀察到 Theme JavaScript 錯誤。
- 因 stale asset 已在點擊前成立，本輪沒有再加入商品、沒有進入結帳、沒有建立訂單。
- 發布閘門維持關閉。下一個最小修補是建立獨立版本化資產檔名，僅改保存中的 snippet 引用；先確認實際載入該檔名，再重跑一次桌機加購。



## 版本化資產檔名重驗（2026-12-15 20:26 UTC）

- Shopify MAIN Theme 已保存未發布歷史版本 `866614adbe5354a9293e6869c7fd99806f02ae8e`；沒有發布正式佈景主題。
- 只新增 `assets/fm-commerce-ajax-v2.js`，內容與 `assets/fm-commerce.js` 完全相同，並將 `layout/theme.liquid` 的單一引用改為新檔名。
- 新舊資產皆為 22,763 bytes，SHA-256 皆為 `e839eb3f81511fe45bc82170fed931b0c5f4f2c103d969b6795f89e7ed7b0be7`。
- Liquid 驗證通過；新資產來源含 `shell.dataset.ajaxCart = 'ready'` 與文件層 `form.fm-browse-quick` submit 委派。
- 精確版本預覽仍實際載入 `fm-commerce.js?v=54635974095449434561796354219`，沒有載入 `fm-commerce-ajax-v2.js`；執行標記仍為空。
- 因 stale asset 在點擊前即可證明，本輪沒有加入商品、沒有開啟結帳、沒有建立訂單。
- 判定：問題已縮小為保存歷史版本預覽沒有套用 `layout/theme.liquid` 與新資產檔名，而不是 Ajax Cart 程式邏輯本身。
- 發布閘門維持關閉。下一個最小任務是建立獨立的未發布 Theme 副本，逐檔套用相同兩項修改；先證明該副本載入 `fm-commerce-ajax-v2.js`，再做一次桌機加購。


## MAIN Theme 保存版本預覽路徑修正（2026-12-15 21:22 UTC）

- 重新核對 Shopify Theme 清單：`203888034169` 仍為 MAIN；另有 `204760449401`「首頁團購區修補預覽 1215」屬其他工作，不得借用或覆蓋。
- MAIN Theme 已保存來源仍正確引用 `fm-commerce-ajax-v2.js`，兩份 Ajax 資產 SHA-256 均為 `e839eb3f…d7b0be7`，且 pending edits 為空。
- Shopify 官方 Theme screenshot 可渲染 MAIN Theme，但此連線沒有產生可供瀏覽器互動的 preview URL；它只能作視覺唯讀核對，不能證明 Ajax click／Network 行為。
- 公開 storefront 加上歷史版本參數仍載入正式舊 `fm-commerce.js?v=54635974095449434561796354219`。因此先前把該網址當成保存歷史版本的互動預覽，是無效驗收路徑。
- 不建立 Theme 副本：目前沒有使用者對本輪複製 Theme 的明確批准，且 Shopify Theme 工作規則禁止僅為保持正式站不變而自行複製。
- 不發布 MAIN Theme 作測試：發布前仍缺桌機、手機與 LINE WebView 的 Ajax 行為證據。

安全替代方案（取代上一節的「自動建立副本」）：

1. 維持 MAIN Theme 保存版本與正式 storefront 不變。
2. 取得明確批准後，才建立專屬未發布驗收 Theme；不得使用其他自動化的 Theme。
3. 該 Theme 必須基於當下 MAIN exact source，只套用既有已驗證檔案，先核對新資產檔名與 SHA。
4. 依序完成桌機、手機、LINE WebView：URL、scrollY、單一 POST、購物車數量／抽屜、live region、原生表單退路。
5. 全部通過後，才可另行請求發布 MAIN Theme；本文件不構成合併或發布批准。
