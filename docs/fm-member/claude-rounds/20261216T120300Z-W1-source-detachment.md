# W1 三來源已讀快照隔離 — 2026-12-16 12:03（里斯本）

## 範圍與去重
- Draft #807，基準 `ba70c8ab101fa7ea2bcb6c6989ed795c1dbf50ef`；堆疊 #800 `f77eb1c4d1a2c11bf18e70bfdb86629a3b4ed807`。前次 11:03 的獨立整合測試兩個 RED，本輪只修正讀取後資料變異。原整合測試 blob `627882db10ba85294be30be25ae584634cc33f79` 完全未改。
- 原會員、LINE、手機排程已暫停且最後輪完成；本輪由開發 Pilot 接手。LINE #802/#804/#805/#806 的 changed filenames 與本次三檔交集為空；不改父分支、購物合約、任何正式環境。營運 12:00 尚執行中，沿用前次 B60 證據；手機無新草稿或實機證據；HQ 原窗口已到期。
- 12:03 查 main `213a3f1805769abe12e7c890ea2b00589f3200fa`，#805 已合併；不是本輪新發布驗收。LINE 10:03 留下的交易競態及權威促銷來源阻擋仍未解除，獨立 CI 不代表跨 PR 整合通過。

## 變更與界線
- 三來源各自原生 Promise continuation 取得時，深拷貝收據及 JSON 形狀資料；不等其他來源完成再取原資料。只讀複本，比對早先獨立期待的收據後才回傳；深凍結複本及外層組合物，不凍結來源。拒絕 getter、Proxy、循環、非標準物件、稀疏或帶額外鍵陣列、非 JSON scalar；共有子物件各自複製。以自有 data descriptor 定義欄位，避免 `__proto__` setter；大稀疏陣列先看鍵數。只用 Node 伺服器的純函式，不是瀏覽器/Edge runtime 合約。
- 信任邊界仍是讀取器提供的資料；`resolve()` 至 continuation 之間同一同步區段的改寫無法證明。-0 在記憶體刻意不正規化，JSON 序列化為 0 不屬本輪內容雜湊或傳輸證明。沒有建立跨來源一致性交易、獨立內容/圖片版本證明、資源大小配額或實店讀取器。本輪未驗證超大合法密集資料/深層 DAG；不可將此純函式暴露給不可信任請求。
- 官方查核： https://nodejs.org/download/release/latest-jod/docs/api/util.html#utiltypesisproxyvalue （Node 專用 isProxy，自 v10 存在；必須先偵測再反射）；https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Object/getOwnPropertyDescriptors （own descriptors，不等於完整巢狀驗證）。沒有新增任何外部平台政策。

## 實際驗收
- 精確拉取基準六個模組、六份測試及獨立整合測試，共 13 個 Git blob，base64 解碼及 `git hash-object` 全同。`package.json` blob `6903c3baac0b14f57ccf8c86ef875ff92ac313d8`，lock `da11f493e4a6b431377906b8e99ee4ac831e43c9`，tsconfig `ef78aa678f3111437fcbd74a79be2e28e6381685`；既有 typecheck `tsc --noEmit`、tsx 及完整 `npm test` 未變。
- Node v24.24.0，清空環境，網路 guard 封鎖 fetch/HTTP/TLS/socket；本次無 DB、正式憑證、真實會員。台北及里斯本各執行：`node --require ./guard.cjs --experimental-strip-types --test lib/line/__tests__/weekly-*.test.ts`（暫存解析 extensionless TS），及 `node --require ./guard.cjs --experimental-strip-types --test docs/fm-member/W1-source-public-integration.test.ts`。這不是全專案 npm/tsx CI，也不替代型別檢查；本機既有依賴與 tsc 缺，前輪依賴下載阻塞不盲重試、不降低原 CI 門檻。

| 驗收 | Asia/Taipei | Europe/Lisbon |
|---|---:|---:|
| 原 core | 44/44 | 44/44 |
| 原 W1 整合 | 6/8，2 RED | 6/8，2 RED |
| 新增首 8 測試，原載入器＋測試 | 12/19，7 RED | 12/19，7 RED |
| 原載入器＋全部新增 10，精確原 blob | 12/21，9 RED | 12/21，9 RED |
| 最終 core（含新增 10） | 54/54 | 54/54 |
| 原 W1 整合（測試未改） | 7/8，1 RED | 7/8，1 RED |

- 首次 fake thenable 反例會持續 pending，限定 15s timeout，改成可完結的 getter/thenable 樣本仍能證明原實作觸發 getter；不是降低預期。新測試中的既有成功項是文字 `__proto__` 自有欄位；補測失敗路徑/凍結與 scalar 在原 blob 均 RED。本次驗收顯示 9 個新增測試由紅轉綠、1 個回歸保護。包含 receipt 正→錯、錯→正、先返回來源且另一來源未完成、巢狀/receipt/envelope getter 零執行、Proxy 零 trap、共用、循環及巨大稀疏陣列。同步/非同步失敗均回 null、不凍結來源，逐層複本 frozen；-0 保留、NaN/Infinity/bigint/undefined/function/symbol 拒絕。
- **未解 RED** `new receipts must not silently authorize stale title and image with otherwise exact IDs and prices`：新版本收據仍能搭配舊顯示內容，不能上線。此次修正不是獨立內容版本雜湊，也不承諾真實來源、HTTP/CDN、商店畫面或付款驗收。
- 日誌 SHA-256（含執行時間）：台北 core `70746da1c343a83dbe3f5af0e96c902828dc8bad0d4c6d722143cf7d50706fac`；里斯本 core `9cc071938f3e8a99d724a8e0f6f2b6102e778ef4ff2059e465f4fb9e69bac17c`；台北原整合後測 `d14eeebb8f5d957ef6931a9edc3ae078a237c83181f83cc90dfb71b17a61db27`；里斯本 `ac318cc1167eb85e8cc98d12d798291021a55541f4ff4f8563a67545f09f2f79`。

## 真實 Claude 2/2＋後審及追問
- 會員 W1 獨立新串（無原碼、真實資料、店名、成本或機密，要求僅文字、不用工具）；12:08–12:11 可見回答。https://claude.ai/chat/250f23ef-1a4c-3a2e-a44b-60b2d1809ded 。首輪送出後可見內容從 constraints 起，未見預擬 goal 標籤，以下摘要/雜湊以畫面可見正文為準（UTF-8、不含末尾換行）。
- 首審 `b2d94dd8a62866df243a33f157d491eab0fdc0ac0d56eff6d0bc2657274a90d3`：獨立預期來源改值後留舊值、個別完成時抓收據、描述符拒 getter；反問稀疏、共用、Proxy/class、深凍結，逐項回答採納。
- 次審 `77cc86eb16bbb8cb8bb58dfff1a6a0502e15a865643ea3e5e9374f6b7ea3f486`：指出 resolve→回調不是同時、偽索引和巨大稀疏、__proto__；採用早掛個別 continuation、只收原生 Promise、標明限制、檢查真實陣列 own keys 及 defineProperty。未擴張成真實內容證明；未要求改既有業務規則。
- 後審 `45222e719c0f1ec6e1580e59e7a2d5aefb00e8eeac23a4fc18f483eea459f9c4`：可留未合併草稿，不可宣稱完成。要求數字對帳、失敗路徑、逐層凍結、scalar。
- 追問 `7ebd6ad2d105d771ec0c3fcd0e41cabe6a88582d2530fb8d841dce08ea8e35ad`：確認 11+8=19、44+8+2=54，指出兩補測原本紅綠及 -0 JSON 序列化。已回基準實驗兩項均 RED、-0 刻意僅保留於記憶體。不因 Claude 文字宣告通過，以上依實驗決定。

## 回復、剩餘項與下輪
- 僅既有 Draft #807 提交，提交後 PR comment 留實際 SHA 及同版 CI；不合併、不正式部署。回復方式：在該草稿分支由擁有者 revert 此單筆（本輪不執行）；原測試與父分支不變。
- W1 下個最小缺口：獨立版本/內容證據，尤其標題、圖片與核准識別鍵；需對真實來源授權、證據由何方建構及舊內容新收據反例另作三題/雙輪；未審新內容不要啟用。全專案 typecheck/npm CI 仍需同 SHA 通過。W2 只購物合約；W3 模擬去重付款退貨回購點數未新增驗收。LINE 原先 CE4、折扣三反例阻擋次數不因本次未重跑而增加；等待有新資料。手機不重跑；HQ 已結束窗口；不動 Partners、營運與換罐付款。
