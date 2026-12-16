# W1 官網公開優惠快照一致性交接

## 本輪定位

- 階段：W1 公開資料／官網首頁與本週優惠頁一致性合約
- 結果：本輪獨立小任務完成；Claude 兩輪雙向前審與一次後審完成
- Branch：`feat/fm-member-w1-public-feed-consistency`
- Parent：`f77eb1c4d1a2c11bf18e70bfdb86629a3b4ed807`（#800 head）
- 實作 commit：`d31e5a87036dfdae9c4879694a25affa797275aa`
- 審查紀錄 commit：`816a32bc822dcec16e370ce861bfccbdabfb432f`
- 遠端單一交付 commit：`7b5c93c341c62c7c7ae657eb6154538c13d8d0cb`
- Draft PR：#807，base 為 `feat/fm-member-w1-source-field-ownership`
- 未修改：schema、migration、正式資料、環境、權限、佈景、購物車、結帳與部署

## Claude 能力與 briefing

- 能力：Claude 雲端網頁，已登入，Opus 5.5 Medium，新對話純文字唯讀
- 第一輪原始 prompt SHA-256：`b0e62641606daab7a70b1c061cb36e2f7aaa3ce0ae8450c85ce998d541a2f0fb`
- 完整前置紀錄檔 SHA-256：`b2095494a9d5a5bb8d12a3d17314eafbbc244c25fef7a5922c91c8ef44ce07d8`
- 後置紀錄檔 SHA-256：`3bacb1c1c8de401d9bacf4304d0a1b17e880f44d58536798266dd6b1af288875`

## Claude 兩輪問題與答覆摘要

1. 空清單是否發布：不依賴未定位的舊測試；本輪直接測 `products=[]` 後 fail closed。
2. 單項失敗是否剔除：不做部分發布，任一商品不完整即兩個 surface 都隱藏。
3. 重複規格如何選：publisher 不自選；來源對齊由 loader／validator 負責。
4. 台北週界如何算：publisher 不重算；只接受 loader 已給的根層版本與有效期。
5. 不同請求如何一致：本輪只保證單次 publication 內同參照，不宣稱跨 HTTP／CDN。
6. 最弱證據追問：Claude 指出 loader 型別不是執行期保證，已補結構錯誤、getter 及來源竄改反例。

## 決策紀錄

- 採納：loader 僅呼叫一次；兩個 surface 共用同一不可變快照。
- 採納：根層與商品逐欄白名單複製；未知欄位、成本及商品版號不外洩。
- 採納：所有欄位先只讀一次，再以同一區域值驗證與複製，封鎖 getter 競態。
- 採納：圖片重用既有 `publicPhoto` HTTPS allowlist。
- 採納：null、同步／非同步例外、then/getter 例外、空或過量商品一律不發布。
- 拒絕：Claude 前審曾假設時間是 ISO 字串；現有程式證明為安全整數，依現況實作。
- 拒絕：在商品新增 version；現有公開合約只有根層 version，不在本輪擴張欄位。
- 待查：跨請求快取一致、舊商品搭配新根層 revision、重複 variant ID 的上游證據。

## 實際產出

- `lib/line/weekly-public-surfaces.ts`
- `lib/line/__tests__/weekly-public-surfaces.test.ts`
- `docs/fm-member/claude-rounds/20261216T013531Z-W1-public-feed-consistency-briefing.md`
- `docs/fm-member/claude-rounds/20261216T013531Z-W1-public-feed-consistency-post-review.md`

## 測試與 CI

- 測試先紅：模組尚未存在時 `MODULE_NOT_FOUND`，證明新測試先行。
- 修正後新模組＋既有 public feed：12 pass、0 fail。
- LINE 全組：646 pass、1 skip、0 fail。
- `npm run typecheck`：通過。
- 測試中的 Prisma `DATABASE_URL` 警告由既有 partner-store fallback 觸發；整組仍 0 fail，未連正式資料庫。
- 遠端 CI：#807 mergeable；Vercel Preview 建置中，尚未宣稱通過。

## 未驗證與阻塞

- 尚未接 Shopify theme；不得把本輪稱為官網正式串接完成。
- 尚未證明兩個 HTTP 請求、不同實例或 CDN 快取跨週一致。
- publisher 無法辨認 loader 將舊商品配上新根層 revision；必須由上游 receipt/revision 合約攔截。
- 未使用真人會員、訂單、點數或換罐資料，沒有正式通知或驗證碼。

## 回滾

- 撤回 `816a32bc` 與 `d31e5a87` 即可移除本輪；目前沒有既有模組 import 新檔。
- 不需資料回復、migration 或環境變更。

## 下一個小任務

先唯讀核對既有 `feat/fm-member-w1-source-revision-binding` 是否已覆蓋「舊商品＋新根層 revision」及重複 variant ID；已有證據就不重做，改依最新交接切回會員 03 的下一個缺口。
