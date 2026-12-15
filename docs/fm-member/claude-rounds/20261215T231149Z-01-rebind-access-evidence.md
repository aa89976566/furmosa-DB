# FURMOSA 會員整合交接｜Stage 01 換綁後舊 LINE 存取證據

## 本輪狀態

- 結果：**本輪獨立小任務完成／Claude 審查待補**。
- 階段：01 防誤綁；只補 #787 上的換綁後路由驗收證據。
- branch：`feat/fm-member-01-rebind-access-evidence`
- parent：`feat/fm-member-01-chat-registration-conflict@a6e8564a6e88c7ee103a17b8cf31c23942139c73`
- 本機等價實作 commit：`5904ee5e577505449f257e127e5e84b1edb6c766`
- 遠端實作與初版交接 commit：`41a4f52ea9312769fe9edd341ac5c70707828eff`
- 狀態記錄更新 parent：`2e6c5b6e9fa6058c4a5b9fab980fc492b5501347`；最終 head 以 PR #795 為準。
- 草稿 PR：#795，base 為 #787 的 branch。
- 沒有修改 `schema.prisma`、migration、正式資料、環境、權限或部署。

## 狀態恢復與重複檢查

- 已讀根 `AGENTS.md`、#785／#787 交接、上一輪 #794 W1 交接、相關 LINE 程式與測試。
- #785：open／draft／mergeable，Vercel 成功，CI run #1723 成功。
- #787：open／draft／mergeable，Vercel 成功；查詢時沒有 GitHub Actions run。
- #793：open／draft／mergeable，Vercel 成功；Stage 03 快照提案組合已完成，未重做。
- #794：open／draft／mergeable，Vercel 成功；W1 來源版本綁定已完成，未重做。
- `feat/fm-member-01-chat-binding` 曾有離線換綁帳本與私有預覽測試，但不在 #785／#787 可合併鏈；本輪沒有搬移或覆寫其檔案。
- 新增全新測試檔，沒有寫入 #785／#787 已改的 `create-customer.ts` 或 `line-binding-guard.ts`。

## Claude 能力與 briefing

- 狀態：`CLAUDE_BLOCKED`；雲端沒有 `claude` 指令，未假裝取得 Claude 意見。
- 模型：不可得。
- 前置 briefing：`docs/fm-member/claude-briefings/20261215T230713Z-01-rebind-access-evidence.md`
- 前置 SHA-256：`6b3da84c9cb5ca4bb40c1428f54490e199bedb4f55a62ebea6245a80f65e544a`
- 後置 briefing：`docs/fm-member/claude-briefings/20261215T231100Z-01-rebind-access-evidence-post.md`
- 後置 SHA-256：`66ca5d24b4621b1e51292211b684d361a1a4a728927001a62550a05047d03fff`
- 前後置結論：待 Claude 恢復後補審；下一個高判斷任務前須先審本輪最新測試。

## 決策紀錄

- 採納：用合成持有人映射驗證完成換綁後的下一次請求，不建立或模擬真人換綁 API。
- 採納：舊 LINE 變訪客；新 LINE 仍取得相同 customer ID、store ID 與 store name，證明會員關聯沒有移到另一會員。
- 採納：舊 LINE 連續重試皆重新查詢且保持訪客，不跨請求快取撤銷前結果。
- 拒絕：不以手機、姓名或會員編號推定本人，不自動合併、不修改點數或其他權益。
- 拒絕：不把本輪宣稱為換綁交易、session 撤銷或進行中請求競態已驗證。
- 待查：進行中請求撤銷、session／token 版本化、正式資料庫原子換綁、稽核與回復。

## 實際產出

- `lib/line/__tests__/member-rebind-access.test.ts`
  - 合法換綁後舊 LINE 下一次請求不得取得會員。
  - 新 LINE 保留同一會員及店家綁定。
  - 舊 LINE 重試不會復活已撤銷結果。
- 前後置去識別 Claude 待審 briefing 各一份。
- 本繁中唯一交接。

## 測試證據

- 目標測試：2／2 通過。
- 會員路由相關：7／7 通過。
- 完整 LINE：316 tests；315 通過、1 項需隔離 CI 資料庫而略過、0 失敗。
- `npm run typecheck`：退出碼 0。
- `NODE_ENV=test npm test`：退出碼 0。
- `git diff --check`：通過。
- 本輪是既有行為的新增驗收證據，測試第一次執行即通過；沒有虛構 RED，也沒有為通過測試修改產品程式。

## CI、未驗證、阻塞與回滾

- PR #795：open／draft／mergeable；Vercel 查詢時 pending，尚無 GitHub Actions run。
- 未驗證正式 HQ／Shopify／LINE／換罐資料、真人身分或正式換綁。
- 未驗證換綁與已開始但未結束的舊帳號請求同時發生時，能否原子撤銷。
- Claude 前置／後置雙審未完成；本輪不可標示 Claude 雙審完成。
- 回滾：關閉後續草稿 PR 或回復本輪測試與 briefing commit；沒有資料或 migration 要回復。

## 下一個小任務

- 依雙線輪替回 W1，先恢復 #794 與最新 W1 交接。
- 核對來源版本 receipt 是否仍缺「非正式載入器／合成 adapter」契約；若已有，改做下一個不接正式資料的 stale／混版拒絕證據。
- 不重寫 #794 檔案，不連正式 Shopify、HQ 或供應商資料，不碰 MIN-9 補給與免運。
