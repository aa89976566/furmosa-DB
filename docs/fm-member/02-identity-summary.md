# 02 會員識別匿名初盤｜2026/12/14

接續 1c5b351、cd0fed9。僅查 HQ 匿名彙總，不合併、不建立綁定。沒有改正式資料。計數單位為資料列，不代表已驗證本人。

|欄位|總列|唯一列|重複列（組）|缺漏|
|---|---:|---:|---:|---:|
|HQ 會員編號|163|163|0|0|
|LINE 主體|163|30|0|133|
|電子郵件|163|4|0|159|
|電話|163|145|11（5）|7|
|換罐訂單按 HQ 關聯查 LINE|6|3|0|3|

四項各自加總等於 163。電話只去除非數字及將台灣 8869 開頭的 12 位數轉為 09 開頭，不代表有效或本人。共用電話不可作自動歸戶依據。換罐訂單缺 LINE 不應取消既有權益。

63 筆具有非 SQL NULL Shopify 快照的 HQ 訂單，快照 customer.id 路徑讀到 0 筆，訂單 customerId 非空 0 筆。完整配對 0，因此雙向衝突無從判定。不可推論全是訪客或 Shopify 無會員。下一步唯讀查快照寫入程式與欄位結構、Shopify 匿名總數，確認可用的店鋪及顧客識別後才重算。不要輸出快照或個人資料。

## 重跑查詢

```sql
WITH c AS (
 SELECT id, nullif(btrim("customerId"),'') h, nullif(btrim("lineUserId"),'') l, nullif(lower(btrim(email)),'') e, nullif(regexp_replace(phone,'[^0-9]','','g'),'') p FROM "Customer"
), keys AS (
 SELECT id,k,v,count(*) over(partition by k,v) n FROM c CROSS JOIN LATERAL (VALUES ('hq',h), ('line',l), ('email',e), ('phone',case when p ~ '^8869[0-9]{8}$' then '0'||substring(p from 4) else p end)) t(k,v)
)
SELECT k,count(*) total,count(*) filter(where v is null) missing,count(*) filter(where v is not null and n=1) unique_rows,count(*) filter(where v is not null and n>1) duplicate_rows,count(distinct v) filter(where n>1) duplicate_groups from keys group by k
UNION ALL
SELECT 'refill_orders',count(*),count(*) filter(where v is null),count(*) filter(where v is not null and n=1), count(*) filter(where v is not null and n>1), count(distinct v) filter(where n>1) from refill_orders r left join keys k on k.id=r.customer_id and k.k='line';

WITH o AS (
 SELECT nullif(btrim(external_store),'') shop, nullif(shopify_snapshot #>> '{customer,id}','') sid, "customerId" h FROM "Order" WHERE shopify_snapshot IS NOT NULL
), pairs AS (SELECT DISTINCT shop,sid,h FROM o WHERE shop IS NOT NULL AND sid IS NOT NULL AND h IS NOT NULL)
SELECT count(*) total,count(sid) snapshot_customer_id,count(h) hq_link,count(*) filter(where sid is not null and h is not null and shop is not null) complete_rows,
(select count(*) from (select shop,sid from pairs group by shop,sid having count(*)>1) a) shop_conflicts,
(select count(*) from (select shop,h from pairs group by shop,h having count(*)>1) b) hq_conflicts from o;
```

W2 接續 #763 入口攔截與失效時拒絕原價加入。CI 先做隔離驗收，不改主分支或使用正式憑證。

## 2026/12/14｜02、03、05 訂單識別查核與權限模擬

更正初盤查詢。lib/shopify/intake-policy.ts 的 shopifySnapshot 回傳 order 包裝，order.customer 只挑姓名與聯絡欄位，未保留 id。lib/shopify/intake.ts 依商店及外部訂單鍵收單。不可將無會員關聯視為漏單或訪客。

```sql
SELECT count(*) total, count(shopify_snapshot #>> '{order,id}') order_path, count(shopify_snapshot #>> '{order,customer,id}') customer_path, count(*) filter(where shopify_snapshot #>> '{order,id}' = external_order_id) matching_order, count(*) filter(where nullif(trim(external_store),'') is not null and nullif(trim(external_order_id),'') is not null) complete_store_keys,count(distinct (external_store,external_order_id)) distinct_keys,count("customerId") linked FROM "Order" WHERE shopify_snapshot IS NOT NULL;
```

63 筆有快照訂單全有店鋪及訂單鍵、63 組相異、63 筆快照訂單編號吻合。巢狀顧客 ID 及 HQ 訂單會員外鍵各 0。Shopify customersCount(limit:null) 精確計數 143 個顧客檔案，未核登入或跨站交集。不得按聯絡資料自動合併。

order-owner.mjs 為單店及單 LINE provider 模擬，所有驗證狀態來自模擬伺服器，禁止直接接用戶欄位。僅 visible 可展示，其他狀態對顧客統一不顯示。候選不寫入、不回傳明細。node --test docs/fm-member/order-owner.test.mjs 通過 20/20，含換綁舊帳號、跨店、衝突、重試及未驗歸戶。未連正式系統。回復僅撤銷本次提交。

下一步交替 W2 入口分流與 03 關聯版本。05 先以 Shopify 唯讀核對原訂單是否有顧客 ID，僅留匿名計數，再評估獨立映射。禁止改舊快照或直接增加雜湊輸入，須先驗同時間重播與版本相容。未獲准前不建表不回填。#756、#764、#765 另有並行工作，未動其檔案。

## 2026/12/14｜05 原單核對邊界

接 9e383fb、94b2384。HQ 只讀彙總再確認 63 筆有快照訂單，同一 Shopify 店鋪 63 筆、十進位訂單鍵 63 筆。讀取逐筆鍵受阻，未取得 Shopify 對應原單的顧客識別。63 筆均待核，不能推論為訪客。未輸出或保存明細，未歸戶。

order-audit.mjs 限模擬。未來在已授權的內部執行環境中，以店鋪及訂單鍵核對原訂單，ID 全程使用十進位字串。核實店鋪、範圍、分頁完整、欄位無錯誤與資料時效後才傳入批次。來源必須拒絕權限不足與截斷，不可把拒讀轉為空值。僅回傳計數。相同來源重送去重，矛盾另列，訂單無結果、欄位缺失、明確空值分開。distinctCustomers 為附加統計，不參加訂單總和。有顧客鍵仍須通過本人驗證與獨立歸戶審核。

node --test docs/fm-member/order-*.test.mjs 本輪 15 新增、20 原有，共 35 過，0 敗。僅合成資料。回復僅撤銷本提交。未動 #756、#763、MIN-9。下輪 W2 補非 all 分類混合加購與舊結帳攔截，再回 03 換綁版本與撤銷。05 仍需受控環境執行匿名核對。未改正式資料。
