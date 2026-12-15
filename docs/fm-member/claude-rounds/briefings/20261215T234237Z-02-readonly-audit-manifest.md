# Claude 前置審查 briefing｜02 唯讀查核輸入 manifest

## 去識別背景

- 既有階段 02 已有四來源匿名 extractor 合約與 snapshot 組裝器。
- 正式 HQ、Shopify、LINE、換罐資料權限尚未在本輪取得；不得假設可讀取。
- 本輪只使用合成資料，新增「可否執行唯讀匿名查核」的純函式邊界。
- 不查正式資料、不產生 digest、不自動合併、不改 schema／migration／權限／部署。

## 擬定最小任務

新增一個 manifest 驗證器，要求 HQ、Shopify、LINE、換罐各且僅一筆來源狀態：

- `read_only`：必須明確聲明匿名輸出、禁止寫入、禁止自動合併，並附 canonical revision digest。
- `unavailable`：不得附 revision，必須使用固定阻塞原因碼。
- 拒絕 raw identifiers、PII、未知／缺漏／重複來源、額外欄位與互相矛盾的狀態。
- 輸出只保留固定來源順序、狀態、原因碼與 revision digest；不得帶入任何 record。

## 請逐題回答並標註高／中／低信心

1. 目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？請引用上述證據。
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？請明列必測案例。
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？請區分可自動判斷與需人工核准。

## 已知阻塞

`CLAUDE_BLOCKED`：目前雲端環境沒有 Claude CLI 或已授權 Claude 工具。本檔保存待補審上下文；不得把其他模型或本代理的判斷冒充 Claude。
