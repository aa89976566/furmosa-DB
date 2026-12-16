# W1 官網公開優惠快照：Claude 後置審查

- 時間：2026-12-16T01:35:31Z
- 模型：Claude Opus 5.5（Medium）
- 管道：已登入的 Claude 雲端網頁；另一個新對話、純文字、禁止工具

## 送審內容

> W1 後置審查，純合成資料。最終 diff 新增兩檔：weekly-public-surfaces.ts 與 4 項測試。publishWeeklySurfaces(load) await loader 一次；null、同步/非同步例外、getter 例外、缺欄位、products 空或超過 4、型別錯、非法金額皆回 null。成功時逐欄白名單複製，只輸出根層 version/revision/currency/startsAt/endsAt/products 與商品公開七欄；凍結商品、陣列、快照，homepage 和 weeklyPage 共用同一參照。來源之後被竄改不影響快照，根層/商品 cost 與商品 version 被移除。依現有 weeklyPublicFeed 證據，startsAt/endsAt 是非負安全整數，不採前審 ISO 字串假設。未接 theme/cache，不宣稱跨請求一致；過期與來源混版仍由 loader 負責。
> 實測：新+weekly-public 10/10；LINE 全組 644 pass、1 skip、0 fail；tsc --noEmit 通過。無 schema/migration/正式資料/部署。
> 請找具體回歸、漏測、安全與回滾缺口，標高/中/低信心；只建議本輪必要修正，限 350 字。

## Claude 結論摘要

- 高信心：若 getter 在驗證與複製之間回傳不同值，可繞過檢查；每欄必須只讀一次。
- 高信心：補齊 products 0／1／4／5、非法金額及 then getter 反例。
- 中信心：確認時間區間、重複 ID、完全白名單、原始型別及 HTTPS 圖片。
- 低信心：日後接頁時宜增加不含敏感值的拒絕原因記錄點。
- 回滾低風險：目前無既有 import，只須撤回兩個新檔。

## 一次必要修正

- 採納：將根層與商品欄位先各讀入區域變數；驗證與複製共用該值。
- 採納：補計數 getter、then getter、4／5 項邊界、NaN、Infinity、負零、小數及不安全 URL。
- 採納：沿用既有 `publicPhoto`，只輸出允許的 HTTPS Shopify／FURMOSA 圖片。
- 待查：重複 variant ID 與來源跨版仍屬上游 loader／validator 合約。
- 拒絕：本輪不加入記錄或正式整合，避免擴張到環境與部署。

## 修正後驗證

- 新模組＋既有 public feed：12 pass、0 fail。
- LINE 全組：646 pass、1 skip、0 fail。
- `tsc --noEmit`：通過。
