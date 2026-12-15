# 匠寵會員整合交接：Stage 03 匿名證據清單

- 時間：2026-12-15 10:33 UTC
- 階段：03 唯一關聯、本人驗證、換綁、撤銷、稽核與回復
- 結果：本輪獨立小任務完成；Claude 審查待補

## 狀態恢復

- 先讀 `AGENTS.md`、Claude gated workflow、部署目標、上一輪交接、相關程式與測試。
- 本機 `fix/line-five-pack-native-cart` 有三個未提交檔案，未切換、未修改、未覆蓋。
- Shopify theme `main` 未找到 `AGENTS.md`；最新提交仍為 `6f6e52368662154713d620b4b7fe93d35f093e73`。
- Theme 開啟的草稿 PR #7–#11 與本輪文件型 Stage 03 工作無重疊。
- `furmosa-DB` PR #779 保持 Draft、Open；最新查核 `mergeable=false`，未合併、未部署，待平台重算或後續確認差異。

## 分支與提交

- Repository：`aa89976566/furmosa-DB`
- Branch：`feat/fm-member-03-schema-impact`
- Base：`main@4a640f3683318efe54b81b9e9add3307e47d1e9f`
- 本輪程式提交：`b5e8f0438baad5fb99e4c84be9664759077569c4`
- 本輪測試提交：`4faeaa50c15f7a793dc1ff5e3535b4e63f1b11b5`
- Briefing 提交：`9e00823226970fcf8d0f4fd0094b12c32a2d5d88`
- PR：#779

## Claude 狀態

- `CLAUDE_BLOCKED`：環境沒有可執行的 `claude` CLI，也沒有已授權的 Claude 雲端工具。
- 未偽造前置或後置審查；本輪限於可獨立驗證、可回滾的低風險邏輯。
- 待補審 briefing：`docs/fm-member/claude-briefings/20261215T1028Z-03-proposal-manifest.md`
- Briefing SHA-256：`1ea3ea0ef6306d1344ba9b30130cb088798835bb01a4102ff44f7ee2243a2b02`
- Claude 恢復後，須先補審本輪，再開始需要高判斷或商業規則的工作。

## 本輪小任務

新增 Stage 03 匿名來源收據轉換器，將 HQ、Shopify、LINE、換罐四個 Stage 02 收據轉成不可變的 schema 提案審查清單。

### 實際檔案

- `docs/fm-member/03-binding-schema-proposal-manifest.mjs`
- `docs/fm-member/03-binding-schema-proposal-manifest.test.mjs`
- `docs/fm-member/claude-briefings/20261215T1028Z-03-proposal-manifest.md`

### 安全邊界

- 只接受四個指定來源，且每個來源恰好一次。
- 只接受匿名、唯讀、完整、無錯誤且未過期的聚合收據。
- 截止採不含：收據年齡必須小於 `maxAgeSeconds`。
- 輸出只留來源數與匿名筆數，不回傳 digest 或逐筆資料。
- 人工核准限定 `data-owner`、`security`、`oms`；未知、重複或非字串核准直接阻擋。
- 即使三方核准齊全，也只進入人工 schema 審查，`schemaMutationAuthorized` 永遠為 `false`。

## TDD 與驗證

- RED 1：先寫測試，確認缺少模組時出現 `ERR_MODULE_NOT_FOUND`。
- GREEN 1：初版 9/9 通過。
- RED 2：新增未知核准與頂層額外資料測試，確認 2 項失敗。
- GREEN 2：收緊輸入白名單與核准驗證後 11/11 通過。
- 完整隔離套件：607/607 通過，0 失敗，0 略過。
- 未刪除或弱化既有測試；未使用真人資料。

## 決策紀錄

- 採納：只接 Stage 02 匿名收據，避免把來源資料或識別 digest 帶入提案清單。
- 採納：完整證據但人工核准不足時明確阻擋，禁止自動進入 schema 變更。
- 採納：嚴格拒絕未知欄位、未知核准、重複核准與過期證據。
- 拒絕：本輪不建立 DDL、migration、正式資料回填或自動合併。
- 待查：資料擁有者、安全與 OMS 的正式核准流程，需人工確認。

## CI

- `9e00823226970fcf8d0f4fd0094b12c32a2d5d88` 與交接提交 `e6e0f98c89493e39dad011a3977908c22afe42e8`：Vercel Preview 均為 `pending`（2026-12-15 10:34 UTC 查核）。
- 上一輪提交的 Vercel Preview 已成功；本輪仍待新提交結果，不視為已部署。

## 未驗證與阻塞

- Claude 前置／後置雙審待補。
- 未接正式資料庫、正式會員、正式訂單或任何個資。
- 未驗證正式 schema 可行性；本輪清單刻意只供人工審查。

## 回滾

從 PR #779 的隔離分支移除本輪兩個 manifest 檔、briefing 與本交接即可；不涉及資料庫或正式環境回復。

## 下一個小任務

轉入 Stage 04：以純合成資料建立統一入會案例清單驗證器，先覆蓋新會員、官網舊客、換罐舊客、訪客、重複登入、中斷續辦與衝突；不得建立正式會員或發送驗證碼。若 Claude 仍不可用，只做案例矩陣與獨立測試。
