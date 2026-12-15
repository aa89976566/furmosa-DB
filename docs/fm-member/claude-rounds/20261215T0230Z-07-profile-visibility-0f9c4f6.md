# 匠寵會員整合交接｜07 毛孩與活動私有預覽

- 時間（UTC）：2026-12-15T02:30Z
- 階段：07 繁中會員中心／LINE 會員卡私有預覽
- 分支：`feat/fm-member-07-profile-visibility`
- Parent：`476c372f0c0d81b80babe11069d06eb046c4d34b`
- RED commit：`28a86f5aaf8cd441dad5a083b3785e1e8ce74e2e`
- GREEN commit：`0f9c4f659d03cdd09e1d31de57a8f1bf7ff55488`
- Draft PR：[#772](https://github.com/aa89976566/furmosa-DB/pull/772)
- 正式資料／部署：未觸碰；不得合併

## 本輪小任務

在既有離線會員中心投影加入「毛孩」與「我的活動」；只允許已驗證 LINE 會員本人看到完整、revision 一致的批次。未驗證、換綁、過期、時間倒退、讀取不完整、歸屬錯誤、重複鍵或資料格式錯誤一律 fail closed。

## 實際產出

- `docs/fm-member/member-center-preview.mjs`
  - 新增 `prepareMemberProfile`
  - 毛孩與活動資料分別核對 shop、member、revision、完整性與 verified
  - 讀取中與顯示前再次核對身分、換綁世代、revision、時間單調性
  - 對外只保留毛孩名稱／物種／HTTPS 圖片及活動名稱／時間／狀態
  - 不輸出會員、LINE subject、raw key、聯絡、醫療備註等私密欄位
- `docs/fm-member/member-center-preview.test.mjs`
  - 新增 7 項毛孩／活動本人可見性行為測試
  - 既有 18 項購買／回購測試原樣保留

## TDD 證據

1. RED：`node --test --test-name-pattern='verified member sees own pets' member-center-preview.test.mjs`
   - 0 pass／1 fail
   - 預期失敗：`prepareMemberProfile` 為 `undefined`
2. GREEN：`node --test member-center-preview.test.mjs`
   - 25 pass／0 fail
   - 其中既有購買／回購 18 項、新增毛孩／活動 7 項

未執行整個專案測試：本輪透過 GitHub API 建立隔離分支，未改動目前已有其他工作的本機工作樹；待 PR CI 回報後再補記。

## Claude 狀態

- 能力：`CLAUDE_BLOCKED`
- 原因：雲端環境沒有 `claude` 指令，已授權工具清單也沒有 Claude／Anthropic 能力
- 不宣稱已完成 Claude 前後置雙審
- 去識別 briefing SHA-256：`89bf3eedca0640ddc270cc79b60e6affcf94dea0e98fdc5dc8c1445835306250`
- 待補審：Claude 恢復可用時，先審本輪最新 diff、25 項結果與回滾缺口，再開始高判斷任務

## 決策紀錄

- 採納：沿用既有 LINE 已驗證身分與換綁世代；避免另造身份來源。
- 採納：完整 verified 空批次可顯示空清單，與「讀取失敗」明確區分。
- 採納：任何批次不完整或 owner／revision 不一致時整頁隱藏，避免部分洩露。
- 拒絕：不以手機、姓名、會員編號、前端 flag 或空清單推定本人。
- 拒絕：不新增 schema、migration、正式資料查詢、優惠或點數規則。
- 待查：真實 HQ／Shopify／換罐 adapter 欄位需到 02 唯讀盤點後才可對接。

## CI／未驗證

- Draft PR 建立時 mergeability 尚在計算；不合併。
- 未驗證真實 LINE 帳號、正式會員或正式活動資料；本輪禁止真人測試。
- 未驗證正式 adapter、行動版視覺與跨通路資料品質；僅離線合成資料。

## 回滾

- 先回滾 GREEN commit `0f9c4f6`，再回滾 RED commit `28a86f5`。
- 或關閉 PR #772；未部署，因此無正式環境回滾動作。

## 下一個小任務

回到 02 做 HQ／Shopify／LINE／換罐識別欄位的唯讀、匿名查核規格，特別列出毛孩與活動 owner／revision 缺漏；若資料權限仍不足，只交付可執行查核器與合成測試，不讀正式個資。
