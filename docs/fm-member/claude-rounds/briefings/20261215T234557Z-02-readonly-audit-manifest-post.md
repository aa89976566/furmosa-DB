# Claude 後置審查 briefing｜02 唯讀查核輸入 manifest

## 最終去識別差異摘要

- 新增純函式 `createIdentityReadOnlyAuditManifest(entries)`。
- 只接受 HQ、Shopify、LINE、換罐四來源各一次。
- `read_only` 必須分別附 64 位小寫 SHA-256 授權收據 digest 與 revision digest，且無阻塞原因。
- `unavailable` 必須沒有授權收據與 revision，且原因只可為：權限未提供、來源契約未驗證、已核准匿名匯出缺漏。
- 每一來源都必須證明：只輸出匿名資料、禁止寫入、禁止自動合併。
- unknown／missing／duplicate source、raw revision、額外欄位、record／identifier、矛盾狀態一律回傳 `null`。
- 輸出是固定來源順序的 detached manifest；不帶 records、不讀資料、不執行任何外部效果。

## 實際測試

- 第一輪 TDD RED：7 項新增案例 0／7，失敗原因為函式尚不存在。
- 權限補強 RED：加入授權收據欄位後 6／8 通過，證明舊實作無法辨識授權證據。
- 最終目標 GREEN：8／8 通過。
- `node --test docs/fm-member/*.test.mjs`：初版 7／7 通過；授權補強後以目標測試重驗 8／8。
- `NODE_ENV=test npm test`：主測試 2,057 通過、0 失敗、10 skip；middleware／health／retired access 25／25；variant inventory 27／27。
- `npm run typecheck`、`node --check`、`git diff --check`：通過。

## 請尋找並逐項回答

1. 是否仍有身分、權限、資料一致性或 fail-open 回歸？請標註高／中／低信心與證據。
2. 是否漏測 raw identifier、矛盾狀態、來源完整性、輸出洩漏或回滾缺口？
3. 哪些部分仍只能做唯讀或等待人工核准，不能接正式來源？

## 未驗證與安全邊界

- 未驗證四個正式來源的真實唯讀權限、revision 生成與匿名匯出。
- 未接 extractor、snapshot、資料庫或 API。
- 未修改 schema／migration／正式資料／權限／環境／部署。
- `CLAUDE_BLOCKED`：沒有 Claude CLI 或已授權 Claude 工具；本檔待 Claude 恢復後補審。
