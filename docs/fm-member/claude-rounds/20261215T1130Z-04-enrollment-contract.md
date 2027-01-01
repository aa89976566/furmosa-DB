# 匠寵會員整合交接｜2026-12-15 11:30 UTC

## 本輪階段與結果

- 階段：04 統一官網與 LINE 入會。
- 結果：獨立小任務完成；Claude 雙審待補。
- 產出：七種入會案例的純離線安全閘門、11 項測試及去識別審查 briefing。
- 限制：未碰正式會員、訂單、點數、折扣、換罐資料、環境設定、權限或部署。

## 狀態恢復與避讓

- `furmosa-DB` 最新 `main`：`4a640f3683318efe54b81b9e9add3307e47d1e9f`。
- 已讀最新根目錄 `AGENTS.md`；相關 theme 最新 main 未找到 `AGENTS.md`。
- 已核對上一輪 PR #779：Draft、Vercel Preview 成功，未重開相同工作。
- 目前主要工作樹在 `fix/line-five-pack-native-cart`，有三個未提交 LINE 購物車檔案；本輪完全未碰。
- PR #769 與 MIN-9 的五包九折／免運範圍未納入本輪。

## 分支、提交與 PR

- Branch：`feat/fm-member-04-enrollment-contract`
- Parent：`4a640f3683318efe54b81b9e9add3307e47d1e9f`
- 測試提交：`3851b7e982b56dc51a7bf81e3b14c13b863c967b`
- 實作提交：`01f8388012c6d53ac1216ec63ca4c6b3cc0e85e8`
- Briefing 提交：`da66fd6314c8401d59e22ab0c38f2ad91d1a3cd8`
- Draft PR：#780 `會員 04｜統一入會七案例安全閘門`
- PR 狀態：open、draft、mergeable；未合併。

## Claude 能力與待補審

- 狀態：`CLAUDE_BLOCKED`。
- 原因：本雲端環境沒有 Claude CLI，也沒有已授權 Claude 工具；未假裝或代寫 Claude 意見。
- Briefing：`docs/fm-member/claude-briefings/20261215T1124Z-04-enrollment-contract.md`
- SHA-256：`548bc67aef004f685c88f4838cd98fd906bd1e8774bccca9a992041bbf727584`
- 待辦：Claude 恢復可用時，先補審此 briefing 與 PR #780，再開始高判斷新任務。

## 本輪安全閘門

- 七案例必須各一次：新會員、官網舊客、換罐舊客、訪客、重複登入、中斷續辦、帳號衝突。
- 認領依據只允許 Shopify Email 與 LINE 官方帳號；手機、會員編號、姓名一律拒絕。
- 所有案例在本人驗證前不得顯示歷史；不得自動合併帳號。
- 重複登入不得再建會員或重複彈入會視窗。
- 中斷續辦要求安全相對回跳、驗證證明綁定、到期與冪等鍵。
- 衝突必須停止寫入並進人工審查。
- 行銷同意須獨立、可撤銷；必須有個資告知及刪除申請入口。
- 即使清單完整，也只可進人工實作審查；`releaseAuthorized` 永遠為 `false`。

## 決策紀錄

- 採納：用純函式與合成資料建立安全閘門，避免對正式流程產生副作用。
- 採納：所有旗標做嚴格布林驗證，避免字串 `false` 被視為通過。
- 採納：未知欄位與未知案例直接失敗，避免未審新流程靜默放行。
- 拒絕：不以手機、會員編號或姓名作為既有客戶換綁證明。
- 拒絕：不自動合併、不推定五包九折、免運或其他商業規則。
- 待查：現有正式路由是否已具備行銷撤銷、個資告知及刪除申請入口；下一輪只讀對照。

## 實際檔案

- `docs/fm-member/04-unified-enrollment-manifest.mjs`
- `docs/fm-member/04-unified-enrollment-manifest.test.mjs`
- `docs/fm-member/claude-briefings/20261215T1124Z-04-enrollment-contract.md`
- `docs/fm-member/claude-rounds/20261215T1130Z-04-enrollment-contract.md`

## 測試證據

- TDD RED：未實作時 10/10 預期失敗。
- 初版 GREEN：10/10 通過。
- 自我覆核新增非布林旗標案例：先 1 失敗／10 通過，再修正。
- 最終本輪：11/11 通過，0 失敗、0 略過。
- 會員 02、03、04 與既有隔離套件：618/618 通過，0 失敗、0 略過。
- 全程只使用合成資料，未對真人發送驗證碼或通知。

## CI 與未驗證

- PR #780 建立後 Vercel Preview：`pending`（交接建立時）。
- 尚未驗證：真實 LIFF／Shopify Email／LINE OA 登入與回跳；依本輪限制不得對真人測試。
- 尚未驗證：正式資料中的唯一性、重複、衝突與缺漏；本輪未讀正式資料。
- 尚未完成：Claude 前後置雙審；已保存可追蹤 briefing。

## 回滾

- 關閉 PR #780，刪除隔離分支或反向移除上述四個新增文件即可。
- 本輪沒有 schema、migration、正式資料或環境變更，不需資料回復。

## 下一個最小任務

- 以最新 `main` 唯讀對照七案例到實際路由與既有測試，產出匿名 coverage receipt。
- 特別確認行銷同意撤銷、個資告知、刪除申請及安全 return target 的證據。
- 找不到證據時標示缺口或待人工核准，不自動改商業規則或正式流程。
