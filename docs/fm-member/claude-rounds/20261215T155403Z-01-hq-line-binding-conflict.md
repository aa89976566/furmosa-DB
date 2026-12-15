# 會員整合交接｜01 HQ LINE 綁定衝突

## 階段與範圍

- 階段：01 防誤綁。
- 小任務：HQ 顧客一般編輯不得新增、解除或更換 LINE 綁定；重複 LINE user ID 必須拒絕。
- 不含：聊天開戶、本人驗證與正式換綁流程、schema／migration、正式資料與部署。

## Git／PR／並行狀態

- Branch：`feat/fm-member-01-hq-binding-conflict`。
- Parent：`d35e7dbb477c2f5d5e227bd27919dd00ee348d54`（本輪開始時最新 `main`）。
- 本地實作 commit：`1230072`。
- 雲端實作 head：`50a5958e84a99d66e33650d8be452eec6110e4e0`。
- Draft PR：[#785](https://github.com/aa89976566/furmosa-DB/pull/785)。
- 已核對既有 #781、#783；主工作樹另有 `fix/line-five-pack-native-cart` 未提交變更，本輪未碰其檔案。

## Claude 能力與 briefing

- 狀態：`CLAUDE_BLOCKED`；環境沒有 `claude` 指令，未假裝完成 Claude 討論。
- 模型：不可得。
- Briefing：`docs/fm-member/claude-briefings/20261215T152827Z-01-hq-line-binding-conflict.md`。
- SHA-256：`bb45bf3c1e4d5537bfd7d6d7b3ec4e9a7de9350e49871fd111bf8c52af641f2b`。
- 前置／後置結論：待 Claude 能力恢復後補審；下一個高判斷任務前先審本輪最新 diff。

## 決策紀錄

- 採納：HQ 一般編輯只允許 LINE user ID 原值不變，避免沒有本人驗證證據的新增、清除或換綁。
- 採納：相同 LINE user ID 已屬於其他會員時，在更新任何顧客欄位前拒絕。
- 採納：使用 Serializable transaction；P2034 並行衝突回傳重新載入提示，P2002 視為綁定衝突。
- 採納：保留原會員既有 LINE 綁定及合法會員權益，不修改點數、訂單、換罐或活動資料。
- 拒絕：本輪不以手機、姓名或會員編號推定本人，也不自動合併會員。
- 拒絕：不新增 unique constraint，不修改 `schema.prisma` 或 migration。
- 待查：專用本人驗證換綁、撤銷、舊帳號立即失效與稽核回復流程。

## 實際產出

- `lib/customers/line-binding-guard.ts`：LINE 綁定狀態與衝突守門、錯誤映射。
- `lib/customers/create-customer.ts`：HQ 更新改走 Serializable transaction，守門通過後才寫入。
- `lib/customers/__tests__/hq-line-binding-conflict.test.ts`：六組衝突、保留、未綁定、換綁及並行錯誤測試。
- 去識別 Claude briefing；未含個資、秘密、正式訂單或內部成本。

## 完成證據與測試

- RED：新增測試最初因缺少 `line-binding-guard` 失敗，確認能抓到缺少守門邏輯。
- 客戶模組：`node --import tsx --test lib/customers/__tests__/*.test.ts` → 19/19 通過。
- 針對性型別檢查：臨時 tsconfig 僅涵蓋本輪檔案 → 通過；臨時檔已刪除。
- 全專案：`NODE_ENV=test npm test` → 2,125 通過、10 跳過、0 失敗。
- `git diff --check` → 通過。
- 全專案 `npm run typecheck` 在此執行環境分別於 120 秒及 240 秒逾時，沒有型別診斷；不得宣稱通過。

## CI／未驗證／阻塞

- Vercel：PR head `50a5958...` 為 `pending`。
- GitHub Actions：查詢時尚無 workflow run。
- 未驗證：真實 PostgreSQL 併發、專用本人驗證換綁、換綁後舊帳號存取撤銷。
- 阻塞：Claude 雙審待補；全專案型別檢查待 CI。

## 回滾

- 關閉 #785 或回復本分支的四個程式／測試／briefing 變更。
- 沒有資料庫、正式會員、權益、環境或部署需要回滾。

## 下一個最小任務

- 先補 Claude 對 #785 的前後置審查。
- 再檢查聊天開戶 `createCustomerRecord`：重複 LINE user ID 與弱識別資訊不得建立第二會員，先寫隔離測試。
