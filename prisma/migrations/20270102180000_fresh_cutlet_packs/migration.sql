-- These two 50g packs are prepared to order. Leave historical movements and reversals intact.
-- Refuse to replace an unexpected version of the posting function.
DO $guard$
DECLARE
  current_body text;
BEGIN
  SELECT prosrc INTO current_body FROM pg_proc
  WHERE oid = 'public.hq_bulk_post(text,text,boolean)'::regprocedure;
  IF encode(sha256(convert_to(replace(current_body, chr(13), ''), 'UTF8')), 'hex')
      IS DISTINCT FROM '49c2af4bf1d751111a7a5ab42d12224e76e2608684e0de64f71b06ef53f01840' THEN
    RAISE EXCEPTION 'Unexpected hq_bulk_post source. Review before changing production posting rules.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Product" p JOIN "ProductPriceTier" t ON t."productId"=p.id
    WHERE upper(p.sku) IN ('FUR-0562','FUR-0563') AND (
      p.product_category IS DISTINCT FROM 'STANDARD' OR p.inventory_source_product_id IS NOT NULL
      OR hq_bulk_unit(p.unit) IS DISTINCT FROM 'g' OR t.inventory_policy='variant'
      OR (t."weightGrams"=50 AND EXISTS (SELECT 1 FROM "ProductBundleComponent" c WHERE c."tierId"=t.id))
    )
  ) THEN
    RAISE EXCEPTION 'Cutlet inventory source has changed. Check master data before release.';
  END IF;
END;
$guard$;

CREATE OR REPLACE FUNCTION public.hq_bulk_post(p_source TEXT, p_id TEXT, p_reverse BOOLEAN) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
 src TEXT := p_source || ':' || p_id;
 wh TEXT;
 row RECORD;
 line RECORD;
 tier RECORD;
 actual_unit TEXT;
 amount INTEGER;
 tier_count INTEGER;
 event_key TEXT;
 balance_unit TEXT;
 source_product RECORD;
 component RECORD;
 component_total INTEGER;
 has_recipe BOOLEAN;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('hq:bulk-inventory:v1',0));
 PERFORM hq_variant_post(p_source,p_id,p_reverse);
 SELECT id INTO wh FROM "Warehouse" WHERE code='WH-MAIN';
 IF wh IS NULL THEN RAISE EXCEPTION 'HQ 主倉 WH-MAIN 不存在'; END IF;
 IF p_reverse THEN
   FOR row IN SELECT * FROM "InventoryTransaction" WHERE reference=src AND type='sales_out' AND "eventKey" IS NOT NULL ORDER BY "productId" LOOP
     IF NOT EXISTS (SELECT 1 FROM "InventoryTransaction" WHERE "reversesId"=row.id) THEN
       UPDATE "InventoryBalance" SET quantity=quantity-row.quantity,"updatedAt"=now()
         WHERE "productId"=row."productId" AND "warehouseId"=wh AND unit=row.unit;
       IF NOT FOUND THEN RAISE EXCEPTION 'HQ 回補單位不一致：%',row."productId"; END IF;
       INSERT INTO "InventoryTransaction" (id,"txnNumber",type,"productId","warehouseId",quantity,reference,note,unit,"eventKey","reversesId")
       VALUES ('hqr-'||md5(row.id),'HQR-'||md5(row.id),'return_in',row."productId",wh,-row.quantity,src,'取消／退貨反向回補；原始扣帳 '||row."txnNumber",row.unit,'reverse:'||row."eventKey",row.id);
     END IF;
   END LOOP;
   RETURN;
 END IF;
 IF EXISTS (SELECT 1 FROM "InventoryTransaction" WHERE reference=src AND "eventKey" LIKE 'reverse:%') THEN
   RAISE EXCEPTION '已回補的 HQ 出貨不可重新啟用，請建立新出貨單';
 END IF;
 IF EXISTS (SELECT 1 FROM "InventoryTransaction" WHERE reference=src AND type='sales_out' AND "eventKey" IS NOT NULL) THEN RETURN; END IF;
 FOR line IN
   SELECT i.id,i."productId",i.quantity,i."weightGrams",i.unit,i."variantKey" FROM "ShipmentItem" i WHERE p_source='shipment' AND i."shipmentId"=p_id
   UNION ALL
   SELECT i.id,i."productId",i.quantity,i."weightGrams",i.unit,i."variantKey" FROM "OrderItem" i WHERE p_source='order' AND i."orderId"=p_id
 LOOP
   SELECT * INTO row FROM "Product" WHERE id=line."productId";
   IF EXISTS (SELECT 1 FROM "ProductPriceTier" WHERE "productId"=line."productId" AND inventory_policy='variant') THEN CONTINUE; END IF;
   IF row.product_category <> 'JAR_EXCHANGE' AND row.category NOT IN ('staple_food','treats','freeze_dried','health') THEN CONTINUE; END IF;
   -- 原味雞霸為接單現做；不要求現貨、不扣 HQ 庫存。
   IF upper(row.sku)='FUR-0002' THEN CONTINUE; END IF;
   IF row.product_category='JAR_EXCHANGE' THEN
     actual_unit := 'g';
   ELSE
     actual_unit := hq_bulk_unit(row.unit);
   END IF;
   IF actual_unit IS NULL THEN RAISE EXCEPTION 'HQ 商品 % 實際單位尚未確認',row.sku; END IF;
   IF line.quantity <= 0 THEN RAISE EXCEPTION 'HQ 出貨數量必須大於零'; END IF;
   SELECT count(*) INTO tier_count FROM "ProductPriceTier" t WHERE t."productId"=row.id
     AND (CASE WHEN line."variantKey" IS NOT NULL THEN t.id=line."variantKey"
       WHEN actual_unit='g' THEN t."weightGrams" IS NOT DISTINCT FROM line."weightGrams"
         AND (line."weightGrams" IS NOT NULL OR (row.product_category='JAR_EXCHANGE' AND t.unit='罐' AND t."unitQty"=1))
       ELSE t."weightGrams" IS NOT DISTINCT FROM line."weightGrams" AND t.unit=actual_unit END);
   IF tier_count <> 1 THEN RAISE EXCEPTION 'HQ 商品 % 缺少或無法唯一確認規格，請指定商品規格',row.sku; END IF;
   SELECT * INTO tier FROM "ProductPriceTier" t WHERE t."productId"=row.id
     AND (CASE WHEN line."variantKey" IS NOT NULL THEN t.id=line."variantKey"
       WHEN actual_unit='g' THEN t."weightGrams" IS NOT DISTINCT FROM line."weightGrams"
         AND (line."weightGrams" IS NOT NULL OR (row.product_category='JAR_EXCHANGE' AND t.unit='罐' AND t."unitQty"=1))
       ELSE t."weightGrams" IS NOT DISTINCT FROM line."weightGrams" AND t.unit=actual_unit END);
   SELECT EXISTS (SELECT 1 FROM "ProductBundleComponent" WHERE "tierId"=tier.id) INTO has_recipe;
   IF row.product_category='JAR_EXCHANGE' THEN
     IF has_recipe THEN
       IF row.inventory_source_product_id IS NOT NULL THEN
         RAISE EXCEPTION '換罐商品 % 同時設定配方與單一來源',row.sku;
       END IF;
     ELSE
       SELECT * INTO source_product FROM "Product" WHERE id=row.inventory_source_product_id
         AND product_category='STANDARD' AND status='active' AND inventory_source_product_id IS NULL;
       IF NOT FOUND OR hq_bulk_unit(source_product.unit) IS DISTINCT FROM 'g' THEN
         RAISE EXCEPTION '換罐商品 % 尚未設定有效的庫存來源單品',row.sku;
       END IF;
     END IF;
   END IF;

   IF row.product_category='JAR_EXCHANGE' AND has_recipe AND tier."weightGrams" IS NULL THEN
     IF tier.unit <> '罐' OR tier."unitQty" IS DISTINCT FROM 1 OR line."weightGrams" IS NOT NULL THEN
       RAISE EXCEPTION '換罐配方必須使用一罐規格：%',row.sku;
     END IF;
   ELSIF actual_unit='g' THEN
     IF tier."weightGrams" IS NULL OR tier."weightGrams" <= 0 OR line."weightGrams" IS DISTINCT FROM tier."weightGrams" THEN RAISE EXCEPTION 'HQ 重量規格不一致：%',row.sku; END IF;
     amount := tier."weightGrams" * line.quantity;
   ELSE
     IF tier.unit <> actual_unit OR tier."unitQty" <= 0 THEN RAISE EXCEPTION 'HQ 實際單位規格不一致：%',row.sku; END IF;
     amount := tier."unitQty" * line.quantity;
   END IF;

   -- Skip only the confirmed two-piece packs after the normal tier, quantity and weight validation.
   IF upper(row.sku) IN ('FUR-0562','FUR-0563') AND row.product_category='STANDARD'
      AND actual_unit='g' AND tier."weightGrams"=50 AND line."weightGrams"=50
      AND NOT has_recipe AND row.inventory_source_product_id IS NULL THEN
     CONTINUE;
   END IF;

   -- 按選定規格的配方扣原料，沿用同一帳冊、重試與取消回補流程。
   IF has_recipe THEN
     IF row.product_category NOT IN ('STANDARD','JAR_EXCHANGE') OR actual_unit <> 'g' THEN
       RAISE EXCEPTION '組合必須使用克數或換罐規格';
     END IF;
     SELECT sum("gramsPerPack") INTO component_total FROM "ProductBundleComponent" WHERE "tierId"=tier.id;
     IF tier."weightGrams" IS NOT NULL AND component_total IS DISTINCT FROM tier."weightGrams" THEN RAISE EXCEPTION '組合配方重量與規格不一致'; END IF;
     FOR component IN SELECT c.*,p.unit,p.sku,p.status,p.product_category,p.inventory_source_product_id
       FROM "ProductBundleComponent" c JOIN "Product" p ON p.id=c."componentProductId"
       WHERE c."tierId"=tier.id ORDER BY c."componentProductId"
     LOOP
       IF component.product_category <> 'STANDARD' OR hq_bulk_unit(component.unit) IS DISTINCT FROM 'g'
         OR (row.product_category='JAR_EXCHANGE' AND component.status IS DISTINCT FROM 'active')
         OR component.inventory_source_product_id IS NOT NULL
         OR EXISTS(SELECT 1 FROM "ProductPriceTier" ct JOIN "ProductBundleComponent" cc ON cc."tierId"=ct.id WHERE ct."productId"=component."componentProductId")
       THEN RAISE EXCEPTION '組合原料單位或來源無效：%',component.sku; END IF;
       amount := component."gramsPerPack" * line.quantity;
       SELECT unit INTO balance_unit FROM "InventoryBalance" WHERE "productId"=component."componentProductId" AND "warehouseId"=wh;
       IF balance_unit IS DISTINCT FROM 'g' THEN RAISE EXCEPTION '組合原料尚未完成克數盤點：%',component.sku; END IF;
       -- 沿用 HQ advisory 負庫存規則；不修改其他商品的庫存政策。
       UPDATE "InventoryBalance" SET quantity=quantity-amount,"updatedAt"=now()
         WHERE "productId"=component."componentProductId" AND "warehouseId"=wh;
       event_key := src||':'||line.id||':component:'||component."componentProductId";
       INSERT INTO "InventoryTransaction" (id,"txnNumber",type,"productId","warehouseId",quantity,reference,note,unit,"eventKey")
       VALUES ('hqo-'||md5(event_key),'HQO-'||md5(event_key),'sales_out',component."componentProductId",wh,-amount,src,
         jsonb_build_array(jsonb_build_object('bundleProductId',row.id,'tierId',tier.id,'quantity',line.quantity,'gramsPerPack',component."gramsPerPack",'consumption',amount,'unit','g'))::text,'g',event_key);
     END LOOP;
     CONTINUE;
   END IF;

   -- 規格依換罐商品驗證，實際扣帳身份依來源單品保存；取消仍循原始帳冊。
   IF row.product_category='JAR_EXCHANGE' THEN row := source_product; END IF;
   SELECT unit INTO balance_unit FROM "InventoryBalance" WHERE "productId"=row.id AND "warehouseId"=wh;
   IF NOT FOUND THEN
     INSERT INTO "InventoryBalance" (id,"productId","warehouseId",quantity,unit,"countNote","updatedAt")
     VALUES ('hqb-'||md5(row.id||':'||wh),row.id,wh,0,actual_unit,'未盤點即出貨；以 0 起算並保留負庫存提醒',now());
   ELSIF balance_unit IS NULL THEN
     UPDATE "InventoryBalance" SET quantity=0,unit=actual_unit,"countNote"='未盤點即出貨；舊數字未採用，以 0 起算並保留負庫存提醒',"updatedAt"=now()
       WHERE "productId"=row.id AND "warehouseId"=wh;
   ELSIF balance_unit IS DISTINCT FROM actual_unit THEN
     RAISE EXCEPTION 'HQ 商品 % 實際單位不一致',row.sku;
   END IF;

   UPDATE "InventoryBalance" SET quantity=quantity-amount,"updatedAt"=now()
     WHERE "productId"=row.id AND "warehouseId"=wh;
   event_key := src||':'||line.id;
   INSERT INTO "InventoryTransaction" (id,"txnNumber",type,"productId","warehouseId",quantity,reference,note,unit,"eventKey")
   VALUES ('hqo-'||md5(event_key),'HQO-'||md5(event_key),'sales_out',row.id,wh,-amount,src,
     jsonb_build_array(jsonb_build_object('tierId',tier.id,'quantity',line.quantity,'consumption',amount,'unit',actual_unit))::TEXT,actual_unit,event_key)
   ON CONFLICT ("eventKey") DO NOTHING;
 END LOOP;
END $$;
