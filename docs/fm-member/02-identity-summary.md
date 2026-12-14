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