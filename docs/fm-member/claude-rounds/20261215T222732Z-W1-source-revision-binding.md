# W1 來源版本綁定交接

## 階段與完成判定

- 階段：W1 Shopify／HQ／供應商已核資料唯讀轉換。
- 狀態：本輪獨立小任務完成／Claude 審查待補。
- 未宣稱 Claude 雙審完成；`CLAUDE_BLOCKED`。

## Branch／parent／commit／PR

- branch：`feat/fm-member-w1-source-revision-binding`
- parent branch：`feat/fm-member-w1-stage-binding`
- parent：`bd2ec4e7d766960a8fd40998a012d53440f60190`
- 遠端實作 commit：`fe4a3a769642863f0b815e6c95a21230cdb82de2`
- 本機等價實作 commit：`f87a1d5c44e0b9a73b8474b85b337f68c36a3a66`
- draft PR：#794，base 為 PR #792 的 branch。
- PR #769 最新變更只涉及 LINE 商店結帳／Flex 與 Theme 驗收文件；未修改本輪 4 個檔案，故不重複其工作。

## Claude 能力與 briefing

- 能力：`CLAUDE_BLOCKED`；`command -v claude` 無輸出，且沒有其他已授權 Claude 工具。
- 前置 briefing：`20261215T222732Z-W1-source-revision-binding-briefing.md`
- 前置 SHA-256：`65ecbed639a15e77db1a16e21d55da6d709f0e4c2cbc832026648478c7f7e682`
- 後置 briefing：`20261215T222732Z-W1-source-revision-binding-post-review.md`
- 後置 SHA-256：`32a6b6425148d590e82ec2f7934ca39dfd0230fa4df7eb26239c4b5eb5c33e3b`
- 前置結論：無 Claude 回覆；依既有 AGENTS 與測試證據，僅進行低風險純函式。
- 後置結論：無 Claude 回覆；保存 diff、測試、未驗證與待查項目供下輪優先補審。

## 決策紀錄

- 採納：三個來源各一份 receipt，且 revision、活動週與 shop scope 必須完全符合可信 server expectation。
- 採納：receipt 必須明示 `readOnly=true`、`verified=true`；任一缺漏、重複、混版或格式異常回傳 `null`。
- 採納：沿用 `auditWeeklySources` 已有的 variant 唯一對應、報價、庫存、共庫、SUISA 底價與活動排除規則，不重做第二套商業判定。
- 拒絕：不接受 SKU、前端表單金額或前端核准旗標作為證據。
- 拒絕：不猜測來源保存期限、不自動合併、不連正式資料、不改 schema／migration／部署。
- 待查：Claude 恢復後補審本輪；正式載入器接線另開小任務，不在本輪擴張。

## 實際檔案

- `lib/line/weekly-source-revision.ts`
- `lib/line/__tests__/weekly-source-revision.test.ts`
- `docs/fm-member/claude-rounds/20261215T222732Z-W1-source-revision-binding-briefing.md`
- `docs/fm-member/claude-rounds/20261215T222732Z-W1-source-revision-binding-post-review.md`
- 本交接檔。

## 完成證據與測試

- RED：目標測試因 `weekly-source-revision` 模組不存在而失敗。
- GREEN：目標測試 6／6 通過。
- W1 相關選品、來源稽核與 stage gate：26／26 通過。
- `npm run typecheck`：通過。
- `npm test`：2,439 通過、0 失敗、9 跳過。
- `git diff --cached --check`：通過。
- 額外 storefront runner：5 通過、1 個既有 TypeScript ESM 匯入相容性失敗；fixture 的 `approved` 匯出實際存在，本輪未改該路徑，因此記為未驗證而非本輪回歸通過。

## CI／未驗證／阻塞

- PR #794 建立時 GitHub 尚未完成 mergeability 計算；CI／Vercel 必須以後續唯讀查核為準。
- 未連正式 Shopify、HQ、供應商、LINE 或會員資料；沒有真人測試。
- 未修改正式會員、訂單、折扣、點數、環境、權限、Theme 或部署。
- 唯一協作阻塞為 Claude 能力不可用；已保存去識別 briefing，沒有重複通知使用者。

## 回滾

- PR #794 為疊加草稿；關閉 PR 或撤回遠端實作與交接 commit 即可。
- 不需資料回復、migration 或正式環境操作。
- 不得刪除或弱化既有測試來回滾。

## 下一個小任務

交替回會員線：先恢復 PR #785、#787 與最新 Stage 01 交接，核對 HQ 編輯與聊天開戶是否仍缺「換綁後舊帳號不得存取」的 mock/service 測試；若已完整覆蓋，改做 Stage 02 唯讀、匿名識別欄位查核規格。不得重寫已完成檔案。
