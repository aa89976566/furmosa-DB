# LINE 購物候選選單｜#830 / #831｜規則 v2-A

**僅 PR / Preview 候選；沒有上傳、沒有切換官方選單，不可作為正式發布核准。**

`shop.jpg` 才是候選 JPEG；`hit-bounds.png` 為驗收疊圖，不可上傳成正式選單。
原 20261214 三個 tabs 圖文及動作保留，舊目錄完全不寫。
「找商品」使用既有 `jd=shop_home`：一次到購物首頁，裡面保留搜尋、全部商品、百元及公益；不用只顯示輸入關鍵字的文字。其他八區維持候選 JSON 的原動作。

## 素材來源
全數來自本 repo 的 `scripts/line-menu-20261214/shop.jpg`（Git blob 8478579383dde60c8eced895f557cf1140e34883），不合成產品、不另取網路素材。
- 上方三 tabs：原圖 2500×342 區域。
- 雞霸：原選單已使用、可見的主打雞霸商品攝影；本輪的六款公開可售／唯一 SKU 先前已唯讀確認。
- 本週優惠：原折扣輪廓圖示，沒有折數／金額。
- 團購：原團購人物圖示，不宣稱圖片中有團購商品。
- 找商品：原全部商品四格圖示。
- 送禮訂製：原手心愛心品牌圖示，不冒充客製畫或禮盒照片。
- 購物車：原購物車輪廓圖示；已移除無法確認每項目前公開的舊商品合照（Claude 第六輪補件）。
圖片與文字依候選 bounds 重新原創排版，未改舊 JPEG。

## 這次的隔離驗收
- JPEG 2500×1686、492690 bytes（≤1MB）；格名實際像素高143–144，字色 #1B1B1B，黃色/米白背景，六格文字及圖距邊界至少60px。
- 375/320px 縮圖已由 ChatGPT 目視核對；非 iOS/Android LINE 客戶端。
- 9/9 action ID、三 tabs JSON 動作完全一致；81 個中心／角／交界點及完整 4,215,000 像素各落唯一區。
- 新隔離測試 4/4：menu 動作、bounds、JPEG、實際 Flex body 的搜尋/全部商品/百元/公益（有或無團購時均存在）。
- 原上方 tabs 重壓微差，沒有視覺更動。使用最終 JPEG 和 JSON 完成測試。
- Claude 原第六輪同意同 PR 候選與 shop_home 路由；依三個提交前補件修正並驗證；Claude 不曾直接看圖/讀 repo。對話：https://claude.ai/chat/dd58d4f7-3ab8-3ae9-8c22-4db8b361f815
- G3 全可買規格差異、搜尋回原頁與 session、完整新 SHA CI、合法 LINE 手機實機仍各自待驗；不聲稱整份 PR 驗收完成。

## SHA-256（最終檔案）
- shop.jpg: e530e6a8ac46046b0c7ce8ecbbcd4efdad07cdd04cfbce7509746d75e5edcfce
- shop.json: ca0e7b525c745dbbfb93b5d0e5076112e0599ca6f5be371e8450af6a53f37047
- hit-bounds.png: 361ccb3f4f4e57d4b32ea205ea81a96c576820d4f2ffc17ed41c5bfdb1d63223
- 原 shop.jpg: 3498fd28baca8fac0aa6fc7091b4f8f8b8a2cb03f85069a1fba6c36b20bafe21
- 原 shop.json: 59e11b8f19ec39c965cb4e1892bb8aaa7b7c3f100c0c2edcb6cdaa4db329e299
