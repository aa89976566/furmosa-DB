# Stage 04 最新主線入會覆蓋證據｜Claude briefing

## 本輪目標

在既有隔離分支加入一份可機器驗證的唯讀 coverage receipt，逐一記錄七類入會情境及三項合規能力，在指定主線 SHA 中的證據、狀態與阻塞原因。此 receipt 不執行資料查詢、不變更正式資料，也不得把未合併分支的行為算成主線能力。

## 已核證狀態

- 主線證據基準：`4a640f3683318efe54b81b9e9add3307e47d1e9f`
- 既有草稿 PR：`#780`，分支 `feat/fm-member-04-enrollment-contract`
- 既有 Stage 04 manifest 測試：11 項通過；跨階段隔離測試：618 項通過
- 另一條舊分支含較完整的身分衝突保護與會員規格，但相對主線已 diverged，且沒有可確認的開放 PR；只能列為 pending evidence，不能列為主線已完成。

## 主線程式證據摘要

1. LINE LIFF 註冊以已驗證 ID token 取得 LINE subject，能建立或更新資料。
2. LINE 未註冊訪客有註冊入口；安全返回路徑與 LIFF 初始化前的瀏覽器暫存已存在。
3. 主線沒有 Shopify customer ID 或 Shopify Email 驗證與 LINE/HQ 唯一關聯的實作證據。
4. 主線沒有獨立行銷同意、個資告知或會員刪除申請流程的實作證據。
5. 主線綁定流程仍有以下 fail-open 風險：
   - 可依會員編號或電話尋找既有顧客。
   - 找到衝突時會以批次更新解除其他資料的同一 LINE ID。
   - 依 LINE ID 查詢仍採第一筆，而非在重複時拒絕。
   - 既有會員更新流程可能自動解除其他同 LINE ID 的綁定並覆寫基本欄位。

## 七類情境的預期 receipt 狀態

- new-member：partial
- website-existing：blocked
- refill-existing：partial
- guest：partial
- duplicate-login：blocked
- interrupted-resume：partial
- account-conflict：blocked

## 合規能力的預期 receipt 狀態

- marketing-consent：blocked
- privacy-notice：blocked
- deletion-request：blocked

## 安全與範圍邊界

- 不使用真人、正式會員、正式訂單或個資。
- 不讀或傳送秘密、內部成本、未公開供應商文件。
- 不修改 schema、不 migration、不部署、不合併、不變更權限或環境。
- 不把手機、姓名或會員編號視為足以換綁的本人驗證。
- 不自動合併、解除或重綁任何身分。
- 本輪只新增 receipt、validator test、Claude 審查摘要與繁中交接。

## 請審查的三題

1. 依以上具體證據，目前方案最可能遺漏的身分、權限、資料一致性或商業邏輯是什麼？請逐項標註高／中／低信心與證據依據。
2. 本輪最小、可驗證、可回滾的小任務與必要測試是什麼？請以 receipt 與 validator 的具體欄位／不變量回答。
3. 哪些假設必須拒絕、改做唯讀或等待人工核准？請列出會造成誤綁、資料外洩或錯誤完成判定的假設。

