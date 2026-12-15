# 匠寵會員整合交接｜02 匿名識別風險分類器

- 時間（UTC）：2026-12-15T03:35Z
- 階段：02 HQ／Shopify／LINE／換罐識別盤點
- 分支：`feat/fm-member-02-identity-risk-audit`
- Parent：`476c372f0c0d81b80babe11069d06eb046c4d34b`
- Scaffold commit：`fad0f85916558b494df0cc1048bdd9625bb71b45`
- RED commits：`77bd13bfb8eae38e7796f0df2841733d5c1af655`、`0977e8edb575ea83e3ec3763dfa9b388e14f7bd5`
- GREEN commit：`c834f53ca4b19cd6325b675ea311f1c99f153f93`
- Draft PR：[#773](https://github.com/aa89976566/furmosa-DB/pull/773)
- 正式資料／部署：未觸碰；不得合併

## 本輪小任務

承接 `02-identity-summary.md` 已有的匿名總數，補一個可重跑的純函式查核器，以合成資料把四系統的識別風險分成唯一、重複、缺漏與方向性衝突。分類器不產生候選合併、不接受 raw ID 或可識別欄位。

## 實際產出

- `docs/fm-member/identity-risk-audit.mjs`
  - 僅接受 complete、errorFree、anonymous 的完整 snapshot
  - HQ、Shopify、LINE、換罐各自統計 source-own key 的唯一／重複／缺漏
  - 計算十二個跨系統方向的 evidence、consistent、conflict 彙總
  - 同一鍵對多個他系統鍵才列衝突；重複但一致的證據不算衝突
  - unknown source、raw ID、額外可識別欄位、重複 row identity、缺 revision 全部 fail closed
  - 輸出不含 digest、source revision 或 merge candidates
- `docs/fm-member/identity-risk-audit.test.mjs`
  - 新增 7 項合成行為測試

## TDD 與回歸證據

1. RED：
   - `node --test --test-name-pattern='classifies each source own key' identity-risk-audit.test.mjs`
   - 0 pass／1 fail
   - 預期失敗：`auditIdentitySnapshot` 為 `undefined`
2. GREEN：
   - `node --test identity-risk-audit.test.mjs`
   - 7 pass／0 fail
3. 會員離線全套：
   - `node --test *.test.mjs`
   - 552 pass／0 fail／0 skipped
   - 以基準分支全部 `docs/fm-member/*.mjs` 加本輪兩檔，在隔離目錄執行

## Claude 狀態

- 能力：`CLAUDE_BLOCKED`
- 原因：本環境沒有 `claude` 指令，已授權工具清單也沒有 Claude／Anthropic 能力
- 不宣稱已完成 Claude 前後置雙審
- 去識別 briefing SHA-256：`ad8568c316f6599614793c8de8ae7772fa113f9b87292102b78efd84cdfe69b3`
- 待補審：Claude 恢復後先審本輪 aggregate contract、552 項結果、方向性衝突口徑與回滾缺口

## 決策紀錄

- 採納：沿用既有 `02-identity-summary.md` 的匿名、不可自動合併邊界。
- 採納：source-own key 重複與跨系統 mapping 衝突分開計算，避免把重送證據誤判成兩個會員。
- 採納：方向性衝突分開呈現；HQ→LINE 一對多與 LINE→HQ 一對多不可互相替代。
- 採納：完整零筆 snapshot 回傳可信零值；不完整或錯誤來源回傳 unavailable。
- 拒絕：不接受姓名、電話、Email、會員編號明碼或 raw LINE／Shopify ID。
- 拒絕：不輸出候選匹配、不合併、不回填、不修改 `schema.prisma`。
- 待查：真實 adapter 如何產生不可逆 digest 與 source revision，需在已授權只讀環境另行驗證。

## CI／未驗證

- Draft PR 建立後等待 Vercel Preview；不視為正式部署。
- 未查正式 HQ、Shopify、LINE、換罐資料；本輪結果全為合成資料。
- 未驗證真實 extractor 的分頁完整性、snapshot 時效與 digest 金鑰管理。
- PR 不觸發正式資料、schema、migration、權限或通知。

## 回滾

- 關閉 PR #773，或依序回滾 GREEN、RED、scaffold commits。
- 未部署且未讀寫正式資料，無資料回復步驟。

## 下一個小任務

02 接續做「匿名 extractor 輸入合約」：列出四系統每個 stable ID 的權威來源、分頁完整性、source revision 與缺漏原因碼；只做 adapter 介面與合成測試，不連正式資料、不新增 digest 金鑰。
