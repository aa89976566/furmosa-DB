# W1 三來源唯讀載入契約交接

## 階段與完成判定

- 階段：W1 Shopify／HQ／供應商已核資料唯讀轉換。
- 狀態：本輪獨立小任務完成／Claude 審查待補。
- 未宣稱 Claude 雙審完成；`CLAUDE_BLOCKED`。

## Branch／parent／commit／PR

- branch：`feat/fm-member-w1-source-loader-contract`
- parent branch：`feat/fm-member-w1-source-revision-binding`
- parent remote commit：`362db7114077b7aff38a8ec53dcff57121d547cc`
- remote implementation commit：`797d4dcce850a9b65f4ac5d46313015dbf858121`
- local equivalent commit：`bf07cab6`
- draft PR：#796，base 為 PR #794 的 branch。
- #794、#795、#785、#787、#793 均維持 open draft 且 mergeable；檢查時各自 Vercel Preview 成功，只有 #785 有 GitHub CI #1723 成功，其他未見 GitHub Actions run。
- #796 建立後為 open draft、mergeable；四個變更檔未與其他開放 PR 重疊。

## Claude 能力與 briefing

- 能力：`CLAUDE_BLOCKED`；`command -v claude` 無輸出，且沒有其他已授權 Claude 工具。
- 前置 briefing：`20261215T233008Z-W1-source-loader-contract-briefing.md`
- 前置 SHA-256：`45254a5fb3af6c02b14c5e836dbd1cfcf18d26840e8c5b0985f4091690106173`
- 後置 briefing：`20261215T233415Z-W1-source-loader-contract-post-review.md`
- 後置 SHA-256：`db37739a14ebfcc2a2c79e5610b7e8bae1afdf4d1661275c9261ee631d5dce54`
- 前置結論：無 Claude 回覆；依既有 AGENTS、#794 契約與測試，只做低風險純 adapter。
- 後置結論：無 Claude 回覆；已保存差異、測試、未驗證項目與待審問題，供能力恢復後優先補審。

## 決策紀錄

- 採納：Shopify、HQ、供應商 loader 同輪各讀一次，不在 adapter 自動重試。
- 採納：每個 loader 的 receipt source 必須符合其固定位置，避免來源對調仍湊滿三份收據。
- 採納：非同步讀取前複製可信 expectation，防止讀取期間 revision、活動週或 shop scope 被改動。
- 採納：loader 例外、主欄位缺漏、stale／混版或 expectation 不符皆回傳 `null`。
- 採納：只組裝 `WeeklySources`；既有 `auditWeeklySources` 才負責 variant、規格、成本、庫存、共庫、活動與底價判定。
- 拒絕：不接受 SKU、前端金額、前端核准旗標，不自動合併局部成功，不產生推薦。
- 待查：正式 loader 的分頁一致性、跨系統原子快照、timeout 與供應商證據保存期限，需另案及人工核准。

## 實際檔案

- `lib/line/weekly-source-loader.ts`
- `lib/line/__tests__/weekly-source-loader.test.ts`
- 前後置 Claude briefing。
- 本交接檔。

## TDD 與驗收證據

- RED 1：新測試因 `weekly-source-loader` 模組不存在而失敗。
- GREEN 1：五項 loader 契約測試通過。
- RED 2：讀取期間 expectation 被修改時舊實作錯誤接受，新增測試如預期失敗。
- GREEN 2：先捕捉 expectation，目標 6／6 通過。
- W1 相關選品、來源稽核、版本與載入：33／33 通過。
- `npm run typecheck`：通過。
- `NODE_ENV=test npm test`：2,454 項；2,445 通過、0 失敗、9 跳過。
- `git diff --check`：通過。

## CI／未驗證／阻塞

- #796 建立時 Vercel 狀態為 pending；未見 GitHub Actions run。後續須以 exact head `797d4dcc...` 唯讀複核。
- 未連正式 Shopify、HQ、供應商、LINE、會員、訂單、折扣或點數；沒有真人測試。
- 未驗證正式 loader、網路 timeout、跨系統原子快照、分頁漂移或多節點執行。
- 未修改 schema、migration、正式資料、MIN-9、環境、權限、Theme 或部署。
- 唯一協作阻塞為 Claude 能力不可用；未假裝完成 Claude 雙審。

## 回滾

- #796 為疊加草稿；關閉 PR 或撤回其實作與交接 commit 即可。
- 無資料庫、正式資料、migration 或部署回復步驟。
- 不得刪除或弱化既有測試來回滾。

## 下一個小任務

依交替規則回會員線。先恢復 #789、#790、#791、#793 與 #795 的最新交接，確認 Stage 02 四來源匿名 snapshot 已完成哪些唯一／重複／衝突／缺漏分類；不得重寫既有 snapshot 或 proposal 檔。若匿名彙總契約已完整，改補「無正式資料權限時的唯讀查核輸入 manifest／拒絕原因」合成測試。仍不得自動合併、連正式資料或碰 schema。
