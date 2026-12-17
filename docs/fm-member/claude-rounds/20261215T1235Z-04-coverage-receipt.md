# 匠寵會員整合交接｜2026-12-15 12:35 UTC

## 階段與本輪結論

- 階段：04 統一入會／最新主線覆蓋證據。
- 本輪獨立小任務完成；Claude 雙審待補。
- 判定維持 `blocked`，不授權發布或正式資料操作。
- 七類入會情境在最新主線均只有 `partial` 或 `blocked`，未誤標為完成。

## Branch／Parent／Commit

- Repository：`aa89976566/furmosa-DB`
- Draft PR：`#780`
- Branch：`feat/fm-member-04-enrollment-contract`
- Main evidence SHA：`4a640f3683318efe54b81b9e9add3307e47d1e9f`
- 本輪開始 head：`8487735b1ae795a0a6666faa6d7bdd904cfa5a74`
- Validator test commit：`45b445cbb611fa738ee4387a2f945ea35d7233fb`
- Coverage receipt commit：`c119788bdd3927437fbf71c548a70a9040849738`
- Briefing commit／本交接前 head：`676b2529fef4fe12cc14fc8fd4970963fc1f5524`

## Claude 能力與狀態

- 嘗試能力：Anthropic Claude Opus 5.5（Vercel AI Gateway）。
- 狀態：`CLAUDE_BLOCKED`。
- 原因：安全層在傳送前拒絕把未公開 repository、PR、commit 與弱點摘要送至外部 Gateway。
- 未繞過、未改寫目的地、未把本代理意見冒充 Claude。
- Briefing SHA-256：`415d16c5a48e8e57abcc9a42a5f3ce4cc4282d9431cb7b5058cb2d128efbd186`
- 待能力恢復後，先補本輪前後置審查，再開始需高判斷的新任務。

## 決策紀錄

### 採納

- 只使用 latest-main 程式作為完成證據。
- 舊 `feat/fm-member-01-chat-binding` 已 diverged、無已確認 PR，只列 pending，不計入主線。
- 以 receipt 明確區分 `partial`、`blocked`、主線證據與待合併證據。
- 主線 fail-open 行為列高風險，要求衝突時停止寫入並轉本人驗證／人工覆核。

### 拒絕

- 拒絕用手機、姓名或會員編號認領既有會員。
- 拒絕衝突時自動解除、合併或換綁。
- 拒絕把未搜尋到實作證據解讀成已完成。
- 拒絕繞過 Claude Gateway 的安全拒絕。

### 待查

- Shopify Email 驗證與 customer ID 唯一關聯尚無 latest-main 實作證據。
- 獨立可撤銷行銷同意、個資告知、刪除申請尚無 latest-main 實作證據。
- 中斷續辦尚缺伺服器端 proof binding、到期與冪等證據。

## 實際產出

- `docs/fm-member/04-unified-enrollment-coverage-receipt.json`
- `docs/fm-member/04-unified-enrollment-coverage-receipt.test.mjs`
- `docs/fm-member/claude-briefings/20261215T1231Z-04-coverage-receipt.md`
- `docs/fm-member/claude-rounds/20261215T1235Z-04-coverage-receipt.md`
- Draft PR `#780` 說明已補最新覆蓋判定、測試與 Claude 阻塞。

## 測試證據

- RED：receipt 尚不存在時，validator `0/6` 通過、`6/6` 預期失敗，原因皆為 `ENOENT`。
- GREEN：coverage receipt validator `6/6` 通過。
- Stage 04：`17/17` 通過、0 失敗、0 略過。
- 跨階段套件：`624/624` 通過、0 失敗、0 略過。
- 指令：
  - `node --test 04-unified-enrollment-coverage-receipt.test.mjs`
  - `node --test 04-unified-enrollment-manifest.test.mjs 04-unified-enrollment-coverage-receipt.test.mjs`
  - `node --test suite/*.test.mjs ../fm-member-02-extractor-contract/*.test.mjs ../fm-member-03-schema-impact/*.test.mjs ../fm-member-04-enrollment-contract/*.test.mjs`

## PR／CI

- PR `#780`：open、draft、mergeable，未合併。
- 本交接前 head：`676b2529fef4fe12cc14fc8fd4970963fc1f5524`。
- Vercel：`pending`；本輪未部署、未促進、未發布。

## 未驗證與阻塞

- 未對真人或正式資料測試。
- 未驗證 Shopify、LINE、HQ、換罐正式資料的唯一關聯。
- 未完成 Claude 前後雙審；只能標示本輪獨立小任務完成。
- 主線仍有四項高風險：弱識別認領、衝突自動解除、重複身分第一筆命中、既有資料覆寫。

## 回滾

- 不需 schema、migration 或資料回復。
- 可在草稿分支依序 revert 本輪文件提交；或關閉 PR `#780`。
- 本輪未觸碰正式資料，無顧客層回滾作業。

## 下一個最小任務

回到階段 01：以最新 main 為基準，先唯讀比較 `89898d1` 與 diverged 的 `feat/fm-member-01-chat-binding`，產出不重複的最小整合差異清單；只挑一個衝突時 fail-closed 的行為，先補隔離測試，再決定可否安全移植到新的最新主線隔離分支。不得直接合併舊分支或寫入目前有其他修改的工作樹。

