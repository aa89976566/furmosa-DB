# Claude round｜08 人工核准 ID 冪等防護

- UTC：2026-12-15T01:30Z
- 階段：08 跨通路回歸／私有預覽 release gate
- Branch：`feat/fm-member-08-approval-idempotency`
- Parent：`476c372f0c0d81b80babe11069d06eb046c4d34b`
- RED commit：`d18e1a88949a163e5ddfba71d5a7099eb29649cb`
- GREEN commit：`395bdafe6f6dbd8d11926b8f42969b42813ebb59`
- DB main：`4a640f3683318efe54b81b9e9add3307e47d1e9f`
- Shopify theme main：`6f6e52368662154713d620b4b7fe93d35f093e73`

## 狀態恢復與範圍

- 已讀 root `AGENTS.md`、上一輪 08 manifest、release gate、測試、開放 PR、#763 與相關分支。
- `feat/fm-member-weekly-plan` 已前進至 `5acfea7`，PR #769 正在處理 LINE 本週優惠／原生購物車，本輪完全避開 W1／W2 與相同檔案。
- 本輪只修正 08 驗收閘門，不碰 HQ、LINE webhook、LIFF、Shopify 正式站或資料庫。

## Claude 能力與 briefing

- 狀態：`CLAUDE_BLOCKED`
- 原因：本輪沒有可用的 Claude Code 執行環境；外掛目錄也沒有可用的 Anthropic／Claude 連線。
- 模型：未取得
- Briefing SHA-256：`acc266e217505db0791ced60ac6e152022dde9a1a85062f20aed660f8ecbcc71`
- 前置審查：未執行，不冒充 Claude 結論。
- 後置審查：待 Claude 恢復後補審本輪兩個程式提交。

Briefing 僅包含問題、檔名、測試邊界及回滾方式；沒有個資、秘密、正式會員／訂單、內部成本或供應商文件。

## 發現與決策

- 發現：閘門會拒絕重複 evidence ID，但重複 approval ID 仍可能被計為兩筆人工決策。
- 採納：用穩定 blocker `APPROVAL_DUPLICATE` fail closed，避免同一商業核准被重複計數。
- 拒絕：不決定退款點數、加入禮、優惠併用或退款商品回購規則；這些仍為待人工核准。
- 待查：Claude 恢復後補做前後置審查；不因缺 Claude 停止低風險、可回滾小任務。

## TDD 與實際修改

1. RED：先新增「重複 approval ID 必須阻擋」行為測試。
2. RED 證據：舊實作回傳 `private-preview-ready`，blockers 為空，測試確實失敗。
3. GREEN：新增 approval ID Set，重複時加入 `APPROVAL_DUPLICATE`。
4. 修改檔案：
   - `docs/fm-member/08-release-gate.test.mjs`
   - `docs/fm-member/08-release-gate.mjs`

## 測試與 CI

- 以 GitHub 上 GREEN commit 的實際檔案載入隔離 V8 行為測試。
- 既有 release gate 行為、第一份 manifest 與新增重複核准案例：24／24 通過。
- 第一次 harness 有 1 項因執行器缺少 `structuredClone` 而未執行；改用 JSON 深拷貝後該案例通過。這不是產品程式失敗。
- Parent commit Vercel：success。
- 本輪完整 GitHub Actions 尚未跑；不得把隔離 harness 冒充正式 CI。

## 安全、未驗證與回滾

- 未修改 `schema.prisma`、migration、正式會員、訂單、折扣、點數、環境、權限或部署。
- 未驗證仍保留：真實付款 callback、跨節點原子收據、LINE 真機 safe area。
- 回滾：依序 revert GREEN `395bdaf` 與 RED `d18e1a8`，不涉及資料回復。

## 下一個小任務

1. Claude 可用時先補審本輪差異與 24 項測試結果。
2. 若仍不可用，改查 07 會員中心「活動／多寵」的未驗證權限顯示，不碰 PR #769 與 W2 檔案。
