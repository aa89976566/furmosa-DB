# 2026-12-16 11:03 UTC 開發 Pilot｜會員 W1 三來源到公開雙頁串接
## 定位及去重
- 原會員任務暫停移交，末次成功 01:41；本 Pilot 10:03 LINE 已交接 #806，改輪會員 W1。HQ 時段 08:03 結束；手機草稿未獲新版本／真機證據，本輪不重跑。
- #807 最新基準 `e8e71e46ea1a673d1b3e1e112f0562f723f390da`（draft、open；Vercel Preview success；GitHub Actions PR 查詢無 run），基準 #800 `f77eb1c4d1a2c11bf18e70bfdb86629a3b4ed807`，上游 #794、#796、#800 既有 revision/loader/欄位測試。#807 既有雙頁快照單元測試未驗三層接通。
- #801 `c0cc47c65ae1c3fd60da6ebeeb278abd057ac136` 已有在途授權回歸；W2 #806 `0b79f530c55941163f9e0e759eb3dd6c9b274cba` 獨立折扣反例仍由 LINE 負責。#769 closed；#802 head 82b52b2、#804 head 15a8221、#805 c98c860 closed、#806 open；文件交集未涉及 W1 本輪新增測試。
- 負責分支 `feat/fm-member-w1-public-feed-consistency`，本輪測試提交 `ed5c86145b6ddce7770c6ff20372e0051bdb171c`，已讀回逐字一致；PR #807。交接提交 SHA 以 PR 最後 commit 為準，不自稱為測試 SHA。
- 來源暫停未重啟；營運 Pilot 當輪中，不操作正式頁及其資料。未改其他工作。

## 真實 Claude 雙向前審與後審
- 會員專用新 Claude 雲端對話：Opus 5.5 Medium、已登入、純文字、不使用其他工具；未讀其他對話。證據 https://claude.ai/chat/eb0807b0-6fd9-3ad4-bf45-a36deb36e60e
- 去識別 SHA-256（依送出的純文字 UTF-8，無尾端換行）：
```
59d632dd6bb18e1fa3bf8d655abb7332f2a758b38e931c10a05a1b1cfd5199e5  brief1.txt
c4c0986e7d58ca37c7d3411dc6964cd98ccda04824eff898f5772ab0d697e78c  brief2.txt
52df4ce2e902fffd52956b58321319e3fb0a54bbb8bf2fee70bfa8cba302d570  brief3.txt
07d6e703d0152cc268f0a4db85e5da7e95695e5755136289f15ff57d3b33db2b  brief4.txt
```
- 第一輪三題：一致性／信任邊界、最小驗收、必須等待；Claude 高信心指出 receipt 只描述 revision、不能證明內容；同一參照不等於不可變；三來源時間及分頁可能偏移。
- 三反問逐答：①固定 fixture 預期 revision 不取自回應；②兩頁同視圖，重複指單來源內 variant；③投影白名單 scalar 分別凍結，但 loader 淺複製巢狀引用；選品 hash 只含 ID、價格、時段。
- 第二輪反駁：時區通過不足以證週界；規格 ID/文字區別；先 load 再 mutation、舊 title/photo 仍可能過；雙頁相同不等於原始來源一致。逐答：台北週一09:00固定而非本地週起，兩個行程驗 offset；現有測試有 startsAt-1、endsAt-1、endsAt；不宣稱已逐一統計 44 案時間；規格 ID 進 hash、文字比對來源，圖片獨立同 ID；只測單一重複 variant 不擅定其他有效商品整批拒絕。
- Claude 確認：正例、舊收據、唯一重複規格、台北週界、不變的兩頁；兩案 RED 只登缺口、不得計通過。
- 後審收到二點：RED 應證明失敗原因而非 fixture 壞；先成功再拒絕應測前次快照沒有污染。已加前置 loaded 非空和可辨差異、增加 S1 成功後 stale receipt 雙頁 null，原 S1 仍不變；兩時區重跑結果如下。未新增 CI job、未變更排程；待後續最小安全修正時須直接以同一探針跑並識別 RED 轉綠。
- 不採用：主機時區不同即活動週不同（與固定台北規則矛盾）、擴大整批拒絕（未核准）、舊版快取保留/清除擅定（無接線證據）。不加入來源自報 digest 作唯一權威，不改 schema、價格與折扣。

## 產出與實測
`docs/fm-member/W1-source-public-integration.test.ts` SHA-256 `f772fcb742c6cd28765d4ea2aa01041842d5b09ac7c5f78465c51466b3db1297`
- 從 exact SHA 抓取六個 W1 純函式及六組既有測試；Node v24.24.0 原生 strip types，僅 extensionless import resolver；禁止 fetch、HTTP／HTTPS／net／TLS／dgram。無外部套件／DB／正式憑證。核對 package.json/lock；npm 完整回歸、tsc 並未在本輪跑（環境無 repo 全樹與既有依賴），不得借前次數字當本輪結果。
- `TZ=Asia/Taipei` 與 `TZ=Europe/Lisbon` 各自跑 `node --require ./guard.cjs --test lib/line/__tests__/weekly-*.test.ts`：各 44 pass、0 fail。
- 在具專案既有依賴的完整 repo 重現：`TZ=Asia/Taipei node --import tsx --test docs/fm-member/W1-source-public-integration.test.ts`（Lisbon 同樣）。本輪同一 guard 執行該檔，初次各 5 pass、2 RED，後審更新後各 6 pass、2 RED，exit 1。無刪減既有測試；探針獨立於 npm test，故例行 CI success 不代表這 2 案通過。
- 通過：三來源和活動一致，實際函式鏈輸出獨立 golden、兩頁同參照；HQ stale receipt 拒絕；唯一重複 variant 拒絕；08:00、08:59:59.999拒絕，09:00通過、截止前1ms通過、截止拒絕；投影後來源異動不影響；S1 後拒絕的下一輪無 publication，既有 S1 不變。
- RED 1：根層 receipt 新、舊 title + matching 供應名稱、舊圖，ID/價格/活動都相同。預期 null；實測發布舊 title/圖，根層 revision 相同；2 TZ 均斷言失敗。
- RED 2：load 成功之後改 source title 及供應 matching title，再投影。預期 null 或原 golden；實測 title changed before projection，非原 title；2 TZ 均失敗。
- 本輪獨立驗收產出完成、Claude 兩輪及後審完成；**W1 整合未通過**，這 2 RED 不得當正式風險已驗，也不得因 CI 綠而放行。只使用合成 fixture；沒有真實個資、訂單、庫存、付款、不部署、不改現行介面。
- 尚未驗：實際 Shopify/HQ/供應 sources、分頁一致性、可信來源內容及時間證據、HTTP/CDN 多實例快取，S1 保留/隱藏策略、預覽與正式畫面。新測試非獨立 CI job，需下輪明確執行。

## 回復與下一項
- 只增加 docs 下獨立測試與交接，沒有產品 import、資料或 migration，回復只撤回本輪文件/測試提交，無正式回復作業；勿因 RED 刪除既有測試。
- W1 下次優先處理 loader nested 引用的隔離（先證資料脫離、再重跑兩 RED）；真正 content/version binding 必須獨立可信證據，不接受自身聲稱，屬後續新工作包需雙審。若有並行者先讓出。輪替時會員03/05或 LINE 未解的新反例按最新交接選一項，勿重跑同 SHA 已驗案例。
- 同版基準 Vercel success：https://vercel.com/aa89976566s-projects/furmosa-db/AdS65x5AFFHVw5D493MTiQY69WYb ；新交接頭 CI 由下次讀回或本輪 PR comment 補上，不將基準當新提交。
