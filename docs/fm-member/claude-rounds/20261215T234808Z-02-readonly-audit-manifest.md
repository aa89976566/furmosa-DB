# 匠寵會員整合交接｜02 唯讀查核授權 manifest

## 本輪狀態

- 結果：本輪獨立小任務完成／Claude 審查待補。
- 階段：02 HQ／Shopify／LINE／換罐識別欄位與重複風險盤點。
- 雲端分支：`feat/fm-member-02-readonly-audit-manifest`
- parent：`feat/fm-member-03-revision-digest@e05781bd25c838d3cb0af6aaae92c245459d86cd`
- 實作與 briefing head：`3312a640031ba0fcd88d921c5e66176a78cccb17`
- Draft PR：[#799](https://github.com/aa89976566/furmosa-DB/pull/799)，stacked on #790。
- 本機驗證工作樹：由乾淨 `main@d35e7dbb` 建立；Git HTTPS 因憑證鏈不可用，雲端檔案透過已授權 GitHub connector 提交到上述精確 parent。

## 恢復狀態與避免重複

- 已讀最新根目錄 `AGENTS.md`、Claude gated workflow、部署 manifest 與 `DEPLOY.md`。
- Shopify theme 根目錄 `AGENTS.md` 查詢失敗；本輪未讀寫 theme。
- 已核對 #773–#778、#789–#791、#793、#795、#796；相關 PR 均為 open／draft，既有 head 的 Vercel Preview 均成功。
- 未發現相同 `fm-member-02-readonly-audit` 分支或 PR；未修改既有 snapshot、extractor、W1 或換綁檔案。
- MIN-9 的補給與免運不在本輪範圍。

## 完成內容

- 新增離線純函式 `createIdentityReadOnlyAuditManifest`。
- HQ、Shopify、LINE、換罐必須各且僅一筆，輸出固定順序。
- `read_only` 必須同時提供 canonical 授權收據 digest 與資料 revision digest。
- `unavailable` 不得附任何 digest，僅接受三種固定原因：
  - `permission_missing`
  - `source_contract_unverified`
  - `approved_export_missing`
- 每一來源都必須證明匿名輸出、禁止寫入、禁止自動合併。
- raw revision、呼叫端自稱核准、PII、records、額外欄位、缺漏／重複／未知來源與矛盾狀態一律 fail closed。
- 輸出不含任何 record 或 identifier，也不連正式來源。

## Claude 前後置審查

- 能力／模型：`CLAUDE_BLOCKED`／無可用模型資訊。
- 前置 briefing：`docs/fm-member/claude-rounds/briefings/20261215T234237Z-02-readonly-audit-manifest.md`
- 前置 SHA-256：`08b89cb6b2653c5f203c8630a91cbfb1432d138a6262bee2c124ebf09171e100`
- 後置 briefing：`docs/fm-member/claude-rounds/briefings/20261215T234557Z-02-readonly-audit-manifest-post.md`
- 後置 SHA-256：`5b317422b50997fc3fee245b7e7c0f91387a58e06eb59f11254b13f3d49d9e5c`
- 原因：環境沒有 `claude` 指令或已授權 Claude 工具；未送出資料，也未冒充 Claude 回覆。
- Claude 恢復後須先補審本輪最新 diff，再開始高判斷或正式來源工作。

## 決策紀錄

- 採納：將「來源可讀」與「資料版本」拆成兩個 digest，避免呼叫端布林值自我核准。
- 採納：權限不足是整個來源不可用，不降級為單筆缺漏或自動補值。
- 採納：可保存結構完整但 `ready=false` 的 manifest，讓人工知道哪個來源阻塞。
- 拒絕：接受電話、姓名、會員編號、raw LINE／Shopify ID、record 或查詢結果。
- 拒絕：在本函式建立 digest、連正式 API、修改權限、產生配對或自動合併。
- 待查：四來源真實唯讀授權收據、revision 生成與匿名匯出；必須取得人工核准後另案驗證。

## 實際檔案

- `docs/fm-member/identity-readonly-audit-manifest.mjs`
- `docs/fm-member/identity-readonly-audit-manifest.test.mjs`
- 前後置 briefing 各一份。
- 本交接檔。

## 測試證據

- 初始 TDD RED：0／7，失敗原因為函式尚不存在。
- 權限補強 RED：6／8，證明舊實作無法辨識獨立授權收據。
- 最終目標測試：8／8 通過。
- `NODE_ENV=test npm test` 最終重跑：
  - 主測試 2,057 通過、0 失敗、10 項隔離跳過。
  - middleware／health／retired access：25／25 通過。
  - variant inventory：27／27 通過。
- `npm run typecheck`、`node --check`、`git diff --check`：通過。

## CI、未驗證與阻塞

- PR #799 建立時 GitHub mergeability 尚在計算；Vercel Preview 尚待回報，不能視為正式部署。
- 未驗證正式 HQ／Shopify／LINE／換罐權限、資料、revision 或授權收據。
- 未使用真人資料，未把 manifest 接到 extractor、snapshot、資料庫或 API。
- `CLAUDE_BLOCKED`；本輪不可標示 Claude 雙審完成。

## 安全與回滾

- 未修改 `schema.prisma`、未 migration、未部署、未合併 main。
- 未變更正式會員、訂單、折扣、點數、環境、權限或 LINE 訊息。
- 回滾：關閉 PR #799，或 revert 本輪新檔提交；沒有資料修復步驟。

## 下一個小任務

- 先補審本輪 Claude briefing（若能力恢復）。
- 兩條線交替回 W1：在 #796 之後，以合成資料為三個唯讀 loader 輸出建立共用轉換輸入契約；只傳既有來源 identity／revision，不加入活動、折扣、成本或寫死商品補位。
