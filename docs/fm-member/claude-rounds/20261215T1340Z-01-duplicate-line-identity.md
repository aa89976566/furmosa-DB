# 2026-12-15 13:40 UTC｜Stage 01 重複 LINE 身分拒絕

## 階段與版本

- 階段：01 防誤綁（LINE 聊天開戶的既有會員查詢）
- 分支：`feat/fm-member-01-identity-conflict`
- 父提交：`4a640f3683318efe54b81b9e9add3307e47d1e9f`（當時最新 `main`）
- 本輪交接前提交：`4137b72ebb089a3c7b3a6290cfe49973834376e2`
- 草稿 PR：#781
- 未修改：`schema.prisma`、migration、正式資料、環境、權限與部署設定

## Claude 狀態

- 狀態：`CLAUDE_BLOCKED`
- Claude CLI：雲端執行環境沒有 `claude` 指令。
- 外部模型 Gateway：安全規則拒絕傳送未公開的程式、PR、提交與弱點細節；本輪未繞過，也未假裝已完成 Claude 審查。
- 待補審 briefing：`docs/fm-member/claude-briefings/20261215T1330Z-01-duplicate-line-identity.md`
- briefing SHA-256：`ae89a52af8ed2ba7903e70a7f9d9ca40cbf9f83d979f7e2c1fa1fe6673440c14`
- 模型：不可得；前置與後置審查皆待補。

## 本輪決策

- 採納：只修正 `findCustomerByLineUserId`，以最多兩筆查詢辨識重複關聯。
- 採納：空白 ID 不查資料庫；重複時回傳不含識別資訊的人工確認錯誤。
- 採納：測試以寫入函式陷阱證明本路徑維持唯讀。
- 拒絕：直接搬用舊分支整份檔案，避免刪除主線新增的綁定函式。
- 拒絕：自動解除舊帳號、挑第一筆、建立會員或合併資料。
- 待查：其他兩個綁定函式仍可解除既有關聯，需另輪先測試再處理。

## 實際產出

- `lib/line/__tests__/bind-customer-identity-conflict.test.ts`
  - 空白 ID 不查詢。
  - 唯一 ID 使用 trim、`findMany`、`take: 2` 與固定欄位。
  - 重複 ID 拒絕且錯誤不洩漏顧客或 LINE 識別資訊。
  - 寫入方法均設陷阱，避免唯讀路徑產生副作用。
- `lib/line/bind-customer.ts`
  - 零筆回傳 `null`，一筆回傳唯一會員，兩筆以上停止並要求人工確認。
- 去識別 briefing 與本交接。

## 測試與核對證據

- TDD RED：新增測試 0/3 通過；確認舊程式會查空白、使用 `findFirst` 且不拒絕重複。
- TDD GREEN：目標測試 3/3 通過。
- `npm run typecheck`：通過。
- `npm test -- --runInBand`：exit 0；合計 2135 tests、2125 pass、10 skip、0 fail。
- 跳過項目皆為既有隔離資料庫測試；本輪未提供或讀取正式資料庫憑證。
- PR #781 逐檔核對：僅 briefing、新測試、`bind-customer.ts` 三檔，沒有 schema、migration、秘密或正式資料。
- 專用 security-diff-scan 的共享參考檔在此環境不可讀；已改做逐檔人工差異核對，不能稱專用掃描完成。
- Vercel（交接前 head `4137b72`）：success；交接提交後需再查新 head。

## 未驗證與阻塞

- 未對真人或正式會員測試。
- 未驗證資料庫是否真的存在重複 LINE user ID；本輪只修正遇到重複時的安全行為。
- Claude 前置／後置雙審待工具恢復後補審。
- 本輪沒有部署、合併或切換正式流量。

## 回滾

- 回滾本分支的查詢提交即可恢復原行為；沒有資料變更或 migration 要回復。

## 下一個小任務

- #781 仍開啟時先避免再寫同一檔；交替推進 W1 的 Shopify／HQ 已核資料唯讀轉換與輸入驗證測試。
- Claude 恢復後，先補審此 briefing 與 #781 最終差異，再進行需要商業判斷的綁定變更。
