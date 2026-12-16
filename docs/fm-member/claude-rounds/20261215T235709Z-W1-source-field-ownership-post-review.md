# Claude 後置審查｜W1 來源欄位所有權

## 去識別最終差異

- 既有 loader 增加三組固定欄位清單。
- 每份來源資料以 `Reflect.ownKeys` 核對 exact own keys。
- 每個允許欄位必須是 enumerable data property；symbol、額外欄位、繼承欄位、non-enumerable 與 accessor 一律拒絕。
- 仍由既有 receipt、revision、活動週及 scope 契約決定來源版本；沒有改選品、價格、成本、折扣、庫存、會員或訂單規則。

## 實際測試

- RED 1：新增三項測試後 6／9，跨來源 own key、symbol、繼承欄位均如預期失敗。
- GREEN 1：加入 exact own-key 驗證後 9／9。
- RED 2：non-enumerable 與 accessor 案例加入後 9／11，兩項如預期失敗。
- GREEN 2：加入 enumerable data-property 驗證後 11／11。
- `npm run typecheck`：通過。
- `NODE_ENV=test npm test`：2,130 項，2,120 通過、0 失敗、10 跳過。
- `git diff --check`：通過。

## 請逐題回答並標註高／中／低信心

1. 這份差異還可能產生哪些資料一致性、安全或回歸缺口？請引用具體程式行為。
2. 五個新增拒絕案例是否足夠；是否還缺一個會改變結論的必要測試？
3. 回滾是否只需撤回 loader 與測試差異；哪些項目仍必須保持唯讀或等待人工核准？

## 未驗證與限制

- 只使用合成資料；未連正式 Shopify、HQ、供應商、LINE、會員、訂單、折扣或點數。
- 本地因 Git HTTPS 憑證阻塞，隔離 worktree 以 main 建立，再重建 #796 的確切五個基準檔做測試；遠端分支必須直接從 #796 exact head 建立。
- 未驗正式 loader 的 JSON 解碼、分頁一致性、timeout 或跨系統原子快照。
- 未部署、未修改 schema、migration、正式資料、環境或權限。
- `CLAUDE_BLOCKED`：環境沒有 `claude` 指令或其他已授權 Claude 工具；本文件待能力恢復後補審。
