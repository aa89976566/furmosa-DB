# 會員整合第 03 階段交接：匿名 snapshot 提案收據橋接

## 本輪狀態

- 結果：本輪獨立小任務完成／Claude 審查待補。
- 階段：02 匿名 snapshot 到 03 schema 提案的唯讀收據橋接。
- 分支：`feat/fm-member-03-snapshot-receipts`
- parent：`origin/feat/fm-member-03-revision-digest@e05781bd25c838d3cb0af6aaae92c245459d86cd`
- 實作 commit（遠端）：`4cd851ac719c14d49c555ad8ec90a6689abe49db`
- Claude 能力：`CLAUDE_BLOCKED`；雲端環境沒有 `claude` 指令，未送出資料，也未冒充 Claude 回覆。
- Claude 模型：無法取得。
- briefing：`docs/fm-member/claude-rounds/briefings/20261215T192840Z-03-snapshot-receipts.md`
- briefing SHA-256：`767db3c44e88ae89acebfc2ac8f35ba9ed472792934f6f5ec1f8059173728d05`

## 恢復狀態與避免重複

- 已讀根目錄最新 `AGENTS.md`；Shopify theme 根目錄仍沒有 `AGENTS.md`。
- 已讀上一輪交接、PR #790 snapshot 契約與 Stage 03 PR #779 提案收據契約。
- parent PR #790 為 draft/open/mergeable；Vercel Preview 成功，GitHub Actions 無 workflow run。
- PR #763 已合併關閉；本輪未重開或修改其檔案。
- MIN-9 的補給與免運不在本輪修改範圍。

## 問題與完成證據

Stage 02 snapshot 已有四來源匿名 revision 與逐筆 digest，但不保存 Stage 03 所需的 scope digest、各來源實際擷取時間或唯讀證據。本輪新增獨立純函式，只有精確提供匿名 audit evidence 時才產生四份提案收據；不得自行捏造缺漏證據。

本輪已完成：

- 重新驗證 snapshot 頂層、四來源 revision、逐筆欄位與 digest。
- 拒絕額外欄位、原始識別、重複 source＋recordKey 與畸形來源。
- audit evidence 僅接受四來源 scope digest、capturedAt 與 `readOnly=true`。
- capturedAt 必須為自然數且不晚於 snapshot asOf。
- 固定輸出 HQ、Shopify、LINE、換罐四份不可變收據。
- 收據只含 Stage 03 精確欄位，不攜帶 records 或逐筆 digest。
- 畸形輸入回傳 `null`，不拋錯、不產生半套收據。

## Claude 前後置審查

- 前置：`CLAUDE_BLOCKED`；已保存去識別 briefing 與 hash，三個必要問題均已列入待補審。
- 後置：`CLAUDE_BLOCKED`；最終 diff、測試結果與未驗證項目留在本交接，下一次 Claude 可用時先補審。
- 未聲稱 Claude 雙審完成。

## 決策紀錄

- 採納：橋接器重新驗證 snapshot，不只信任 complete／anonymous 旗標。
- 採納：scope、capturedAt、readOnly 必須由精確匿名 audit evidence 提供。
- 採納：輸出固定順序並深層凍結，避免後續證據被竄改。
- 拒絕：由 snapshot 推測 scope、擷取時間或唯讀狀態，因現有資料無法證明。
- 拒絕：把逐筆 record digest 傳入 Stage 03；提案只需匿名彙總收據。
- 待查：正式四來源如何產生 audit evidence；本輪不得連正式系統或取得原始資料。

## 實際檔案

- `docs/fm-member/03-snapshot-proposal-receipts.mjs`
- `docs/fm-member/03-snapshot-proposal-receipts.test.mjs`
- `docs/fm-member/claude-rounds/briefings/20261215T192840Z-03-snapshot-receipts.md`
- `docs/fm-member/claude-rounds/20261215T193404Z-03-snapshot-receipts.md`

## 測試與驗收

- RED 1：模組缺失，0 通過、1 失敗。
- GREEN 1：四來源精確收據，1／1 通過。
- RED 2：畸形或可識別 snapshot 未被拒絕，1 通過、1 失敗。
- GREEN 2：精確 snapshot 驗證，2／2 通過。
- RED 3：`null` evidence 會拋錯，2 通過、1 失敗。
- GREEN 3：精確 evidence 驗證且不拋錯，3／3 通過。
- RED 4：輸出可被修改，3 通過、1 失敗。
- GREEN 4：不可變且與 evidence 脫鉤，4／4 通過。
- 會員離線回歸：566／566 通過。
- `node --check`：實作與測試均通過。
- `git diff --check`：通過。
- `NODE_ENV=test npm test`：
  - 主測試 2,067 通過、0 失敗、8 項既有隔離跳過。
  - middleware／health／retired access：25／25 通過。
  - variant inventory：27／27 通過。

## CI、未驗證與阻塞

- parent PR #790：Vercel Preview 成功；無 GitHub workflow run。
- 草稿 PR #791：open／draft／mergeable；Vercel Preview 核對時仍為 pending，GitHub Actions 無 workflow run。
- 未驗證：本橋接分支尚未與 Stage 03 PR #779 正式組合，只以其精確收據契約核對。
- 未驗證：正式 HQ／Shopify／LINE／換罐 audit evidence；未使用真人資料。
- 阻塞：`CLAUDE_BLOCKED`；不阻塞本輪低風險、可回滾的純函式與合成測試。

## 安全與回滾

- 未修改 `schema.prisma`、未 migration、未部署、未合併。
- 未變更正式會員、訂單、折扣、點數、環境、權限或 LINE 訊息。
- 回滾：關閉草稿 PR，或 revert `b0674f1c` 與本交接提交即可；沒有資料回復步驟。

## 下一個小任務

先恢復最新狀態並補做 Claude 待審；若沒有新衝突，再用合成資料建立本橋接收據與 Stage 03 manifest 的獨立組合驗證，確認仍停在人工核准與 schema 審查，不授權資料異動。
