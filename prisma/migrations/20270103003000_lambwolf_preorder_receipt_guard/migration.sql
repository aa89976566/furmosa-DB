-- FURMOSA Lambwolf rolling preorder: exact quote batch, counted pieces, no invented receipts.
-- No catalog, stock, order, or financial rows are created by this migration.
-- Keep earlier shared/variant inventory behavior and reversal history.
CREATE FUNCTION hq_lw_quote_line(p_product TEXT, p_sku TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
 SELECT COALESCE(p_sku ~ '^FM-LW-Q(1[0-9]|[234][0-9])$', false)
 OR EXISTS(SELECT 1 FROM "ProductPriceTier" t
  WHERE t."productId"=p_product AND t.tier_sku ~ '^FM-LW-Q(1[0-9]|[234][0-9])$')
$$;

-- Caller is the HQ order/dispatch transaction. The existing inventory advisory lock
-- prevents racing releases/dispatches; row locks also serialize actual inbound balance updates.
CREATE FUNCTION hq_lw_assert_order_stock(p_order TEXT, p_reserve BOOLEAN DEFAULT true) RETURNS BOOLEAN
LANGUAGE plpgsql AS $$
DECLARE
 o RECORD; l RECORD; t RECORD; p RECORD; wh TEXT; b RECORD;
 demand BIGINT; reserved BIGINT; received BIGINT; already_out BIGINT; returned BIGINT;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "OrderItem" i WHERE i."orderId"=p_order AND hq_lw_quote_line(i."productId",i.sku)) THEN RETURN false; END IF;
 SELECT * INTO o FROM "Order" WHERE id=p_order FOR UPDATE;
 PERFORM pg_advisory_xact_lock(hashtextextended('hq:bulk-inventory:v1',0));
 IF NOT FOUND OR o."paymentStatus" IS DISTINCT FROM 'paid' OR o.status IN ('cancelled','returned')
    OR o."fulfillmentStatus"='returned' OR o.deleted_at IS NOT NULL OR o.archived_at IS NOT NULL THEN
   RAISE EXCEPTION 'Lambwolf 預購訂單須已付款且有效';
 END IF;
 SELECT id INTO wh FROM "Warehouse" WHERE code='WH-MAIN';
 IF wh IS NULL THEN RAISE EXCEPTION 'Lambwolf 預購主倉未設定'; END IF;
 FOR l IN SELECT * FROM "OrderItem" i WHERE i."orderId"=p_order AND hq_lw_quote_line(i."productId",i.sku) ORDER BY i."productId",i.id LOOP
   SELECT * INTO p FROM "Product" WHERE id=l."productId";
   IF NOT FOUND OR p."vendorId" IS DISTINCT FROM 'db080f07-9c1c-427c-b7ea-2eb4be2fa42f'
      OR p.status IS DISTINCT FROM 'active' OR p.product_category IS DISTINCT FROM 'STANDARD'
      OR p.category NOT IN ('toys','accessories','other') OR p.unit IS DISTINCT FROM '件'
      OR p.inventory_source_product_id IS NOT NULL THEN RAISE EXCEPTION 'Lambwolf 預購商品來源或進貨單位待核對'; END IF;
   -- Standard purchase receipts count parent products, not variants. A dual-variant
   -- parent must not release on an interchangeable quantity.
   IF (SELECT count(*) FROM "ProductPriceTier" x WHERE x."productId"=p.id) <> 1 THEN
     RAISE EXCEPTION 'Lambwolf 預購多規格需獨立實收，暫不開放出貨';
   END IF;
   SELECT * INTO t FROM "ProductPriceTier" x WHERE x."productId"=p.id AND x.status='active';
   IF NOT FOUND OR t.tier_sku !~ '^FM-LW-Q(1[0-9]|[234][0-9])$' OR t.tier_sku IS NULL
      OR t.tier_sku IN ('FM-LW-Q29','FM-LW-Q30')
      OR t.shopify_variant_id IS NULL OR t.inventory_policy IS DISTINCT FROM 'shared'
      OR t.inventory_source_tier_id IS NOT NULL OR t.unit IS DISTINCT FROM '件' OR t."unitQty" IS DISTINCT FROM 1
      OR t."weightGrams" IS NOT NULL OR l."weightGrams" IS NOT NULL OR l.unit IS DISTINCT FROM '件' OR l.quantity<=0
      OR NOT COALESCE(l."variantKey" IN (t.id,t.tier_sku,t.variant_key),false)
      OR NOT COALESCE(l.sku IN (t.tier_sku,t.shopify_sku,p.sku),false)
      OR EXISTS(SELECT 1 FROM "ProductBundleComponent" c WHERE c."tierId"=t.id) THEN
     RAISE EXCEPTION 'Lambwolf 預購規格對應待核對';
   END IF;
   SELECT * INTO b FROM "InventoryBalance" WHERE "productId"=p.id AND "warehouseId"=wh FOR UPDATE;
   IF NOT FOUND OR b.unit IS DISTINCT FROM '件' THEN RAISE EXCEPTION 'Lambwolf 尚未核實入庫：%',t.tier_sku; END IF;
   SELECT COALESCE(sum(ri.quantity_grams),0) INTO received
     FROM purchase_receipt_items ri JOIN purchase_receipts r ON r.id=ri.purchase_receipt_id
     JOIN "InventoryTransaction" it ON it.id=ri.inventory_transaction_id
     WHERE r.status='posted' AND r.vendor_id=p."vendorId" AND r.warehouse_id=wh
       AND ri.product_id=p.id AND it."productId"=p.id AND it."warehouseId"=wh
       AND it.type='purchase_in' AND it.unit='件' AND it.quantity=ri.quantity_grams AND it.quantity>0;
   SELECT COALESCE(sum(-quantity),0) INTO already_out FROM "InventoryTransaction"
     WHERE "productId"=p.id AND "warehouseId"=wh AND type='sales_out' AND unit='件' AND "eventKey" LIKE '%:lw-quote:%';
   SELECT COALESCE(sum(ret.quantity),0) INTO returned FROM "InventoryTransaction" ret
     JOIN "InventoryTransaction" sale ON sale.id=ret."reversesId"
     WHERE ret."productId"=p.id AND ret."warehouseId"=wh AND ret.type='return_in' AND ret.unit='件'
       AND sale."eventKey" LIKE '%:lw-quote:%';
   SELECT COALESCE(sum(quantity),0) INTO demand FROM "OrderItem" WHERE "orderId"=p_order AND "productId"=p.id;
   reserved := 0;
   IF p_reserve THEN
     SELECT COALESCE(sum(si.quantity),0) INTO reserved FROM "ShipmentItem" si
       JOIN "Shipment" s ON s.id=si."shipmentId"
       WHERE si."productId"=p.id AND s.status IN ('pending','packed') AND s."orderId" IS DISTINCT FROM p_order;
   END IF;
   IF received<=0 OR LEAST(b.quantity,received-already_out+returned)-reserved<demand THEN
     RAISE EXCEPTION 'Lambwolf 實收數量不足，整筆訂單維持待採購／待到貨：%',t.tier_sku;
   END IF;
 END LOOP;
 RETURN true;
END $$;

-- Existing deferred shipment/order accounting still owns closed/returned history.
-- Wrapper executes ordinary lines first, and the scoped counted-piece ledger after;
-- the entire caller transaction is rolled back on ANY failure.
ALTER FUNCTION hq_bulk_post(TEXT,TEXT,BOOLEAN) RENAME TO hq_bulk_post_before_lambwolf;
CREATE FUNCTION hq_bulk_post(p_source TEXT, p_id TEXT, p_reverse BOOLEAN) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
 oid TEXT; src TEXT := p_source||':'||p_id; wh TEXT; l RECORD; key TEXT; scoped_count BIGINT; prior_count BIGINT;
BEGIN
 IF p_reverse THEN PERFORM hq_bulk_post_before_lambwolf(p_source,p_id,true); RETURN; END IF;
 IF p_source='order' THEN
   IF EXISTS(SELECT 1 FROM "OrderItem" i WHERE i."orderId"=p_id AND hq_lw_quote_line(i."productId",i.sku)) THEN
     RAISE EXCEPTION 'Lambwolf 預購須以整筆已核實到貨的出貨單出貨';
   END IF;
   PERFORM hq_bulk_post_before_lambwolf(p_source,p_id,false); RETURN;
 END IF;
 IF p_source<>'shipment' THEN PERFORM hq_bulk_post_before_lambwolf(p_source,p_id,false); RETURN; END IF;
 SELECT "orderId" INTO oid FROM "Shipment" WHERE id=p_id;
 SELECT count(*) INTO scoped_count FROM "ShipmentItem" i WHERE i."shipmentId"=p_id AND hq_lw_quote_line(i."productId",i.sku);
 IF scoped_count=0 AND NOT EXISTS(SELECT 1 FROM "OrderItem" i WHERE i."orderId"=oid AND hq_lw_quote_line(i."productId",i.sku)) THEN
   PERFORM hq_bulk_post_before_lambwolf(p_source,p_id,false); RETURN;
 END IF;
 IF oid IS NULL THEN RAISE EXCEPTION 'Lambwolf 預購需連結已付款顧客訂單'; END IF;
 PERFORM 1 FROM "Order" WHERE id=oid FOR UPDATE;
 PERFORM pg_advisory_xact_lock(hashtextextended('hq:bulk-inventory:v1',0));
 IF EXISTS(SELECT 1 FROM "InventoryTransaction" WHERE reference=src AND "eventKey" LIKE 'reverse:%') THEN
   RAISE EXCEPTION '已回補的 Lambwolf 出貨不可重新啟用';
 END IF;
 SELECT count(*) INTO prior_count FROM "InventoryTransaction" WHERE reference=src AND type='sales_out' AND "eventKey" LIKE '%:lw-quote:%';
 IF prior_count>0 THEN
   IF prior_count<>scoped_count THEN RAISE EXCEPTION 'Lambwolf 出貨帳冊不完整，需人工核對'; END IF;
   PERFORM hq_bulk_post_before_lambwolf(p_source,p_id,false); RETURN;
 END IF;
 IF NOT hq_lw_assert_order_stock(oid,false) OR scoped_count=0 THEN RAISE EXCEPTION 'Lambwolf 訂單與出貨明細不一致'; END IF;
 -- No shipment splitting, no silent substitutions, including ordinary items of a mixed order.
 IF EXISTS (
   (SELECT "productId",sku,"variantKey",unit,"weightGrams",sum(quantity) FROM "OrderItem" WHERE "orderId"=oid GROUP BY 1,2,3,4,5
    EXCEPT SELECT "productId",sku,"variantKey",unit,"weightGrams",sum(quantity) FROM "ShipmentItem" WHERE "shipmentId"=p_id GROUP BY 1,2,3,4,5)
   UNION ALL
   (SELECT "productId",sku,"variantKey",unit,"weightGrams",sum(quantity) FROM "ShipmentItem" WHERE "shipmentId"=p_id GROUP BY 1,2,3,4,5
    EXCEPT SELECT "productId",sku,"variantKey",unit,"weightGrams",sum(quantity) FROM "OrderItem" WHERE "orderId"=oid GROUP BY 1,2,3,4,5)
 ) THEN RAISE EXCEPTION 'Lambwolf 預購混單必須整筆一起出貨'; END IF;
 IF EXISTS(SELECT 1 FROM "Shipment" s WHERE s."orderId"=oid AND s.id<>p_id AND s.status NOT IN ('cancelled','returned')) THEN
   RAISE EXCEPTION 'Lambwolf 預購訂單已有另一張有效出貨單';
 END IF;
 PERFORM hq_bulk_post_before_lambwolf(p_source,p_id,false);
 SELECT id INTO wh FROM "Warehouse" WHERE code='WH-MAIN';
 FOR l IN SELECT i.*,t.id AS tier_id,t.tier_sku FROM "ShipmentItem" i
   JOIN "ProductPriceTier" t ON t."productId"=i."productId" AND t.status='active'
   WHERE i."shipmentId"=p_id AND hq_lw_quote_line(i."productId",i.sku) ORDER BY i."productId",i.id LOOP
   UPDATE "InventoryBalance" SET quantity=quantity-l.quantity,"updatedAt"=now()
    WHERE "productId"=l."productId" AND "warehouseId"=wh AND unit='件' AND quantity>=l.quantity;
   IF NOT FOUND THEN RAISE EXCEPTION 'Lambwolf 實收庫存已變動，請重新核對'; END IF;
   key := src||':'||l.id||':lw-quote:'||l.tier_sku;
   INSERT INTO "InventoryTransaction"(id,"txnNumber",type,"productId","warehouseId",quantity,reference,note,unit,"eventKey")
   VALUES ('hqo-'||md5(key),'HQO-'||md5(key),'sales_out',l."productId",wh,-l.quantity,src,
     jsonb_build_array(jsonb_build_object('tierId',l.tier_id,'quoteSku',l.tier_sku,'quantity',l.quantity,'consumption',l.quantity,'unit','件'))::text,'件',key);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION hq_lw_quote_line(TEXT,TEXT), hq_lw_assert_order_stock(TEXT,BOOLEAN), hq_bulk_post(TEXT,TEXT,BOOLEAN) FROM PUBLIC;
