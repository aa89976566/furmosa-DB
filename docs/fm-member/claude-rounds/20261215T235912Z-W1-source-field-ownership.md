# W1 來源欄位所有權交接

## 階段與完成判定

- 階段：W1 Shopify／HQ／供應商已核資料唯讀轉換。
- 狀態：本輪獨立小任務完成／Claude 審查待補。
- 未宣稱 Claude 雙審完成；`CLAUDE_BLOCKED`。

## Branch／parent／commit／PR

- branch：`feat/fm-member-w1-source-field-ownership`
- parent branch：`feat/fm-member-w1-source-loader-contract`
- parent remote commit：`411aa6d9dc69d6b39ca9c7b7ed58f9b602473bf2`
- remote implementation head（交接檔前）：`7a5be5e81cdffd4d5b684be59740639943bd4619`
- local reconstruction baseline：`d94fc6ff`；僅供隔離測試，未推送。
- local equivalent implementation commit：`25a6f895c487324f8eb57427d8532bb611e0b747`
- draft PR：#800，base 為 PR #796 的 branch。
- 恢復狀態時 #796、#799 均 open draft；#796 mergeable 且 Vercel success，#799 mergeable 且 Vercel pending。
- 建立前已確認遠端沒有同名 branch；#800 只疊加既有 loader、測試及本輪唯一文件。

## Claude 能力與 briefing

- 能力：`CLAUDE_BLOCKED`；`command -v claude` 無輸出，且沒有其他已授權 Claude 工具。
- 前置 briefing：`20261215T235323Z-W1-source-field-ownership-briefing.md`
- 前置 SHA-256：`6ff90db9ab15544d73a8cb8bc2b59061956a1f326ddc7e014b6fa8f186d659e5`
- 後置 briefing：`20261215T235709Z-W1-source-field-ownership-post-review.md`
- 後置 SHA-256：`6a18fdbf40e4d453983334cc3b020f1fec97c4c29c47fe9c42ee6a358a1efb3c`
- 前置結論：無 Claude 回覆；依 AGENTS、#796 loader 契約與合成測試，只做欄位所有權 fail-closed 修補。
- 後置結論：無 Claude 回覆；已保存差異、測試、未驗證項目與待審問題，供能力恢復後優先補審。

## 決策紀錄

- 採納：Shopify、HQ、供應商各自只有固定 own keys，避免後載來源覆寫先前資料。
- 採納：使用 `Reflect.ownKeys`，symbol 也視為額外欄位並拒絕。
- 採納：必要欄位必須是 enumerable data property，拒絕繼承、non-enumerable 及 accessor。
- 採納：任何不符直接回傳 `null`；不先修剪再繼續、不重試、不自動合併、不產生推薦。
- 拒絕：不接受來源自報的額外核准、價格、成本、折扣、庫存或推薦欄位。
- 待查：正式 loader 的 JSON 解碼、分頁一致性、timeout 與跨系統原子快照需另案及人工核准。

## 實際檔案

- `lib/line/weekly-source-loader.ts`
- `lib/line/__tests__/weekly-source-loader.test.ts`
- 本輪前後置 Claude briefing。
- 本交接檔。

## TDD 與驗收證據

- RED 1：新增跨來源 own key、symbol、繼承欄位後 6／9；三項如預期失敗。
- GREEN 1：加入 exact own-key 驗證後 9／9。
- RED 2：新增 non-enumerable 與 accessor 後 9／11；兩項如預期失敗。
- GREEN 2：要求 enumerable data property 後 11／11。
- `npm run typecheck`：通過。
- `NODE_ENV=test npm test`：2,130 項；2,120 通過、0 失敗、10 跳過。
- `git diff --check`：通過。
- 本地 full suite 以 main 加 #796 五個確切基準檔重建；遠端 branch 直接以 #796 exact head 建立。

## CI／未驗證／阻塞

- #800 建立時 GitHub 尚未完成 mergeability／Vercel 狀態計算；須以最終 exact head 唯讀複核。
- 未連正式 Shopify、HQ、供應商、LINE、會員、訂單、折扣、點數或真人資料。
- 未驗正式 loader 的 JSON 解碼、分頁漂移、timeout、跨系統原子快照或多節點執行。
- 未修改 schema、migration、正式資料、MIN-9、環境、權限、Theme 或部署。
- 唯一協作阻塞為 Claude 能力不可用；未假裝完成 Claude 雙審。

## 回滾

- #800 為疊加草稿；關閉 PR 或撤回本輪 loader、測試及文件 commit 即可。
- 無資料庫、正式資料、migration 或部署回復步驟。
- 不得刪除或弱化既有測試來回滾。

## 下一個小任務

依交替規則回會員線。先恢復 #789 至 #800 最新交接，確認 HQ 編輯、聊天開戶、換綁後舊帳號拒絕與 Stage 02 匿名 manifest 是否已有並行工作；不得重寫既有檔。若均已完成，優先做 Stage 03 純合成「撤銷／回復後只有目前綁定帳號可讀」契約與冪等測試，仍不改 schema、不連真人或正式資料。
