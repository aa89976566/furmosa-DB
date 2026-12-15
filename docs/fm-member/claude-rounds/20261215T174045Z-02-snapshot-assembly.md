# FURMOSA 會員整合交接：02 四來源匿名 snapshot 組裝

## 本輪狀態

- 階段：02 識別欄位與重複風險盤點（離線、匿名、唯讀邊界）
- 分支：`feat/fm-member-02-snapshot-assembly`
- parent：`6e2727c773991dd32a7341423360354a220dd5f2`（`origin/feat/fm-member-02-extractor-contract`）
- 實作 commit：`0fa9865bd78fd4b33a64caf5aa03f50b9e69e2ef`
- 雲端 connector 實作／測試／briefing head：`173029bd64ee1b1c2fde278d81216348e689ad92`
- Draft PR：[#789](https://github.com/aa89976566/furmosa-DB/pull/789)，open／draft／mergeable。
- 備註：執行環境無 Git HTTPS credential，改用已授權 GitHub connector 逐檔提交；內容以 hash 核對，不宣稱雲端 commit 與本機 commit 相同。
- 正式資料、schema、migration、部署、通知：皆未接觸

## 恢復狀態與避免重工

- 已讀根目錄 `AGENTS.md`、上一輪交接、相關程式與測試。
- 已核對階段 02 草稿 PR #773–#778；皆 open、draft、mergeable，既有 Vercel Preview 成功，未發現 GitHub Actions workflow。
- #773 已有匿名風險分類器；#774 已有共用 extractor 合約；#775–#778 已有 Shopify、HQ、LINE、換罐 adapters。
- 本輪沒有重寫 adapters，只補四份 adapter 輸出的安全組裝邊界。

## Claude 審查狀態

- 能力／模型：`CLAUDE_BLOCKED`／無可用模型資訊。
- 原因：此雲端執行環境沒有 `claude` 指令；未送出資料，也未假裝取得 Claude 回覆。
- 待補審 briefing：`docs/fm-member/claude-rounds/briefings/20261215T173106Z-02-snapshot-assembly.md`
- briefing SHA-256：`5165c3947b6ed65f0b081259445429c1b7aad025707af7f2d4cf9f653ec30a22`
- 前置／後置結論：無；Claude 恢復可用時須先補審本次最新 diff，再開始高判斷任務。

## 決策紀錄

- 採納：四來源必須各一次，缺漏、重複、未知來源一律 fail closed。
- 採納：batch revision 必須與 receipt 一致，擷取時間必須位於明定時間窗。
- 採納：僅接受 SHA-256 digest 或 null；record source、欄位集合與 missing reason 計數均重新驗證。
- 採納：接受目前 adapters 的匿名統計摘要，但驗證結構與總數後不帶入 snapshot。
- 採納：輸出 detached copy 與固定來源順序，避免後續修改輸入污染稽核快照。
- 拒絕：姓名、電話、Email、會員編號、raw LINE／Shopify ID、訊息、店名與毛孩資料。
- 拒絕：依相似欄位自動合併、產生 merge candidate、回填、換綁或授權。
- 待查：正式唯讀資料的 revision、時間 receipt 與 digest 產生權限；未核准前不得連線。

## 實際產出

- `docs/fm-member/identity-snapshot-assembly.mjs`
  - 組裝 HQ、Shopify、LINE、換罐四批匿名資料。
  - 驗證完整性、revision、時間窗、列邊界、缺漏原因與 adapter 匿名摘要。
  - 不輸出來源摘要、不保存 raw identifier、不產生合併建議。
- `docs/fm-member/identity-snapshot-assembly.test.mjs`
  - 覆蓋完整、缺／重／未知來源、revision、時間窗、raw／PII、跨來源、重複列、缺漏原因、零筆與 adapter 摘要。

## 測試證據

- TDD RED：初版 7 項因組裝器尚不存在而 0／7 通過。
- TDD GREEN：核心組裝邊界 7／7 通過。
- adapter 摘要 RED：新增實際 adapter 摘要案例後 8／9 通過，證實原邊界過窄。
- adapter 摘要 GREEN：補精確摘要驗證後 9／9 通過。
- `node --test docs/fm-member/*.test.mjs`：561／561 通過，0 失敗、0 跳過。
- `NODE_ENV=test npm test`：exit 0；主段 2,067 通過、0 失敗、8 項既有跳過；variant-inventory 27／27 通過。
- `node --check`（實作與測試）：通過。
- `git diff --check`：通過。

## CI 與未驗證項目

- 本地驗證完成；PR #789 無 GitHub Actions workflow，Vercel Preview 建置中，未視為正式部署。
- 未驗證正式 HQ／Shopify／LINE／換罐資料結構與資料量。
- 未驗證正式 digest key 管理、revision 來源、時間 receipt 與跨系統一致性。
- 未把組裝器接到分類器或任何正式 pipeline；這是刻意保留的安全邊界。
- 未對真人、正式會員、訂單、點數或換罐權益測試。

## 回滾

- 關閉本輪草稿 PR，或 revert PR #789 的新檔提交即可。
- 本輪只有新檔，不需資料修復、migration 或部署回滾。

## 下一個小任務

- 先恢復最新階段 03／04 交接、分支、PR 與 CI，再挑一個未被其他輪占用的離線小任務。
- 若 Claude 恢復，先補審本輪 briefing 與 diff；若仍不可用，繼續低風險合成測試，不做高判斷或正式資料連線。

## 完成判定

- 本輪獨立小任務完成，測試證據齊全。
- Claude 雙審未完成，狀態為 `CLAUDE_BLOCKED／審查待補`。
