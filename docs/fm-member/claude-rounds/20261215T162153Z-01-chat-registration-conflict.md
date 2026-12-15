# 2026-12-15 16:21 UTC｜Stage 01 聊天開戶重複 LINE 身分拒絕

## 階段與版本

- 階段：01 防誤綁（LINE 聊天／LIFF 共用建戶邊界）
- 分支：`feat/fm-member-01-chat-registration-conflict`
- 父分支：`feat/fm-member-01-hq-binding-conflict`
- 父提交：`34d84a4ea0b75b6517dfc566c33be7c63b26a759`
- 實作提交：`411ba853a663e77cfaf037ffea0f38321eb5c6dd`
- 草稿 PR：#787（base：`feat/fm-member-01-hq-binding-conflict`，避免與 #785 重複檔案）
- 未修改：`schema.prisma`、migration、正式資料、環境、權限與部署設定

## Claude 狀態

- 狀態：`CLAUDE_BLOCKED`
- 能力：此雲端環境沒有 `claude` 指令；未假裝已完成 Claude 前置或後置審查。
- 模型：不可得。
- 待補審 briefing：`docs/fm-member/claude-briefings/20261215T160207Z-01-chat-registration-conflict.md`
- briefing SHA-256：`73cc37912b4c1fda4a859de886e4630a1cea805e09431696dad3da5418f05ddf`
- 前置結論：待補審；本輪只依 AGENTS.md、既有測試與安全邊界完成低風險獨立修補。
- 後置結論：待補審；下一次 Claude 可用時，必須先審本提交再進入新高判斷任務。

## 本輪決策

- 採納：在共用建戶函式的 Serializable 交易內，以 LINE user ID 再查一次衝突。
- 採納：命中既有 LINE 身分時 fail closed，不 create、update、updateMany，也不顯示識別資料。
- 採納：同名或同手機但 LINE 身分未命中時，只能建立權益獨立的新會員，不接管舊權益。
- 採納：沿用既有 P2034／P2002 衝突映射，讓並行或未來唯一鍵衝突停止並要求重試／驗證。
- 拒絕：依姓名、手機、會員編號自動合併、解除舊帳號或換綁。
- 拒絕：修改 schema、執行 migration、讀取真人資料或部署。
- 待查：#781 尚未合併；其「重複 LINE 查詢拒絕」與本輪「建戶交易邊界」互補，不應互相覆蓋。

## 實際產出

- `lib/customers/line-binding-guard.ts`
  - 新增新會員 LINE 綁定可用性檢查；空 LINE 維持原有非 LINE 建戶行為。
- `lib/customers/create-customer.ts`
  - 共用建戶改在 Serializable 交易中先檢查 LINE 身分，再建立會員。
  - 交易衝突使用既有 fail-closed 錯誤映射。
- `lib/customers/__tests__/chat-registration-conflict.test.ts`
  - 重複 LINE user ID 必須拒絕且完全不寫入。
  - 同名同手機但 LINE 未命中時，只建立獨立會員且不帶入權益欄位。
- 去識別 briefing 與本繁中交接。

## 測試與完成證據

- TDD RED：新測試 0/2；舊程式未查 LINE 衝突，重複身分仍直接建戶。
- TDD GREEN：目標測試 2/2 通過。
- 相關測試：50/50 通過，0 失敗。
- `npm run typecheck`：通過，exit 0。
- `npm test -- --runInBand`：exit 0；合計 2,127 tests、2,117 pass、10 skip、0 fail。
- 10 項略過皆為既有隔離資料庫條件；本輪未提供或讀取正式資料庫憑證。
- `git diff --check`：通過。
- 父 PR #785 GitHub CI run #1723：success；本分支 CI 待 GitHub 排程完成後核對。

## 未驗證與阻塞

- 未對真人或正式會員測試；只使用合成資料與資料庫 mock。
- 未直接驗證正式資料是否已有重複 LINE user ID；本輪只處理遇到衝突時的安全行為。
- Claude 前置／後置雙審待工具恢復後補審，本輪不可標示 Claude 雙審完成。
- 未部署、未合併、未變更正式會員、訂單、點數或通知。

## 回滾

- 回滾實作提交 `411ba853a663e77cfaf037ffea0f38321eb5c6dd` 即可恢復原建戶行為。
- 沒有 schema、migration 或資料變更需要回復。

## 下一個小任務

- 依兩線交替規則，改推進 W1：以唯讀、合成 fixture 驗證 Shopify variant ID 對 HQ ProductPriceTier 的唯一轉換；遇到缺漏、重複或成本矛盾一律列待查，不折價、不自動推薦。
- 開始前重新查 main、#781、#785、MIN-9 與最新交接，避免重複或覆蓋。
