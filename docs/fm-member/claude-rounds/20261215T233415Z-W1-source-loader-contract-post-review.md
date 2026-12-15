# Claude 後置審查 briefing（去識別）

## 最終差異摘要

- 新增 `weekly-source-loader.ts`，只接受三個伺服器端 loader 與可信 expectation。
- 三個 loader 同輪各呼叫一次；將 Shopify 商品／活動、HQ tiers、供應商 terms 組成一份 `WeeklySources`。
- 在非同步讀取前複製 expectation，防止讀取期間 revision、活動週或 shop scope 被改動。
- loader 例外、來源身分對調、主欄位缺漏、receipt stale／混版或 expectation 不符皆回傳 `null`。
- 不重試、不自動合併、不執行推薦、不連正式服務。

## 實際測試

- RED 1：模組不存在，目標測試失敗。
- GREEN 1：來源各讀一次、對調、例外不重試、主欄位缺漏、混版等 5／5 通過。
- RED 2：非同步讀取期間 expectation 被修改時錯誤接受，1 項如預期失敗。
- GREEN 2：先捕捉 expectation，目標 6／6 通過。
- W1 相關：33／33 通過。
- `npm run typecheck`：通過。
- `NODE_ENV=test npm test`：2,454 項；2,445 通過、0 失敗、9 跳過。
- `git diff --check`：通過。

## 未驗證與安全邊界

- 未連正式 Shopify、HQ、供應商、LINE、會員、訂單或折扣資料。
- 未驗證正式載入器的分頁一致性、跨系統原子快照、網路 timeout 或供應商資料保存期限。
- 未改 schema、migration、正式資料、MIN-9、環境、權限、Theme 或部署。
- adapter 只建立一致快照；仍須交給既有 `auditWeeklySources`，不能直接發布或折價。

## 請審查並依證據標註高／中／低信心

1. 是否仍有身分、權限、資料一致性或商業邏輯回歸？
2. 是否漏測來源對調、局部成功、例外重試、讀取期間版本改變或畸形主欄位？
3. 是否有應改成唯讀、fail closed 或等待人工核准的假設？
4. 回滾是否只需撤回本輪新檔即可，是否還有資料回復風險？

請只提出一次必要修正；不得要求正式資料、schema、部署、秘密或擴大商業規則。

## 能力狀態

`CLAUDE_BLOCKED`：本雲端環境沒有可用的 Claude CLI 或已授權 Claude 工具。未收到 Claude 回覆，不能宣稱完成後置審查；此 briefing 保存供能力恢復後補審。
