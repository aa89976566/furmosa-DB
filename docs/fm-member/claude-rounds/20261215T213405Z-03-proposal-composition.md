# FURMOSA 會員整合交接：Stage 03 快照提案組合

## 本輪狀態

- 結果：**本輪獨立小任務完成／Claude 審查待補**。
- 階段：02 匿名快照收據銜接 03 schema 提案人工審查。
- 分支：`feat/fm-member-03-proposal-composition`
- parent：`feat/fm-member-03-snapshot-receipts@24184a3d7ee4beea9316647de84658d23af379bc`
- 遠端實作 commit：`9e84a3583a0051ada6083c3b71b7409b4e60fc48`
- 草稿 PR：#793，base 為 `feat/fm-member-03-snapshot-receipts`。
- Claude 能力：`CLAUDE_BLOCKED`；雲端沒有 `claude` 指令，未假裝取得 Claude 意見。
- Claude 模型：無法取得。

## 狀態恢復與重複檢查

- 已讀 `furmosa-DB/AGENTS.md`、上一輪 Stage 03 收據交接、相關程式與測試。
- PR #791、#792 均為 open／draft；核對時可合併且 Vercel 成功。
- PR #779 為 open／draft，保存 Stage 03 schema impact 與 manifest 契約。
- PR #763 已合併，Vercel Ready；本輪未重開其 LINE 本週優惠工作。
- 搜尋 MIN-9 只命中 #788 的排除說明，沒有找到本輪可寫入的 MIN-9 PR；本輪未碰補給或免運。
- `furmosa-shopify-theme/AGENTS.md` 查無檔案（GitHub 404），未臆造規則。
- 開啟 PR 前已核對沒有其他 receipt→manifest 組合分支或同檔寫入。
- 本機曾試合併 #779，發現會帶入 50 個無關檔案後立即 revert，未推送；遠端以 parent 精確樹建立單一乾淨提交。

## Claude briefing 與雜湊

- 前置：`docs/fm-member/claude-rounds/briefings/20261215T212716Z-03-proposal-composition.md`
- 前置 SHA-256：`7205b292239789b66ea18e8efcc8e981986079995d0eda32f76281144cc5cb58`
- 後置：`docs/fm-member/claude-rounds/briefings/20261215T213222Z-03-proposal-composition-post.md`
- 後置 SHA-256：`0861545edc38272669cb856e64d1744cf900b6443cdf410ebc5411cc59130e47`

## 決策紀錄

- 採納：有效快照先投影成四來源匿名唯讀收據，再交由既有 manifest 驗證。
- 採納：組合入口只接受四個精確欄位，呼叫端夾帶 approvals 一律拒絕。
- 採納：組合層固定 `approvals: []`，有效證據也只能停在 `APPROVALS_INCOMPLETE`。
- 採納：`evaluatedAt` 不得早於 `snapshot.asOf`，避免以時間倒退接受證據。
- 採納：證據缺漏回 `SOURCE_EVIDENCE_INCOMPLETE`，不產生半套提案。
- 拒絕：自動核准、schema 異動、migration、正式資料查寫、真人測試。
- 待查：資料負責人、安全、OMS 的真實人工核准與正式來源收據。

## 實際產出

- `docs/fm-member/03-snapshot-proposal-composition.mjs`
- `docs/fm-member/03-snapshot-proposal-composition.test.mjs`
- 同 PR 納入 #779 的 Stage 03 impact／manifest 契約與原交接，消除未宣告跨分支相依。
- 前後置 Claude 待審 briefing 各一份，均不含個資、秘密、成本或供應商文件。

## 測試證據

- 先紅：模組缺少時，目標測試 0/1，確認測試可捕捉缺口。
- 再綠：新增目標測試 5/5。
- Stage 03 合併回歸：29/29。
- 會員文件全回歸：591/591。
- `npm run typecheck`：退出碼 0。
- `NODE_ENV=test npm test`：退出碼 0；既有採用測試 25 通過、1 項需真實隔離 Postgres 而略過。
- `node --check`、`git diff --check`：通過。
- 測試期間未設定 `DATABASE_URL` 的 Prisma 降級日誌屬既有測試路徑；最終退出碼仍為 0。

## CI、未驗證、阻塞與回滾

- PR #793：open／draft；建立當下 GitHub 尚在計算 mergeability，CI 尚未回報。
- 未驗證：正式 HQ／Shopify／LINE／換罐資料、真人身分與人工核准。
- 未驗證：Claude 前後置雙審；下一次 Claude 可用時須先補審本提交。
- 阻塞：`CLAUDE_BLOCKED`，但不阻塞本輪純函式、合成資料、可回滾小任務。
- 回滾：關閉 #793 或刪除本分支即可；沒有 schema、migration、正式資料或部署需要回復。

## 下一個小任務

- 依雙線輪替回到 W1：以合成／已核摘要建立 Shopify variant、HQ `ProductPriceTier` 與供應商核准證據的唯讀正規化入口。
- 缺 variant 唯一對應、有效報價、庫存或品牌條件時必須 fail closed；不產生推薦、不沿用 12/14 舊金額。
