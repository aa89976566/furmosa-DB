-- 好好寵物美容：HQ、POS 與 LINE 換罐使用同一份店家身分。
-- POS 登入帳號與密碼由 HQ 的安全帳號工具建立，不在 migration 寫入憑證。

DO $$
DECLARE
  conflicting_merchant RECORD;
BEGIN
  SELECT "id", "name"
  INTO conflicting_merchant
  FROM "Merchant"
  WHERE "merchantId" = 'MER-0029';

  IF FOUND AND (
    conflicting_merchant."id" <> 'merchant_haohao'
    OR conflicting_merchant."name" <> '好好寵物美容'
  ) THEN
    RAISE EXCEPTION 'MER-0029 已屬於其他店家，停止建立好好寵物美容';
  END IF;
END
$$;

INSERT INTO "Merchant" (
  "id",
  "merchantId",
  "name",
  "type",
  "types",
  "commissionRate",
  "status",
  "notes",
  "createdAt",
  "updatedAt"
)
VALUES (
  'merchant_haohao',
  'MER-0029',
  '好好寵物美容',
  'jar_exchange',
  ARRAY['jar_exchange']::TEXT[],
  0.30,
  'active',
  '[來源] HQ、POS、LINE 換罐合作店家同步',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("merchantId") DO NOTHING;

INSERT INTO "merchant_settings" (
  "id",
  "merchant_id",
  "appointment_enabled",
  "line_notification_enabled",
  "created_at",
  "updated_at"
)
SELECT
  'merchant_settings_haohao',
  "id",
  FALSE,
  TRUE,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Merchant"
WHERE "merchantId" = 'MER-0029'
ON CONFLICT ("merchant_id") DO UPDATE SET
  "appointment_enabled" = FALSE,
  "updated_at" = CURRENT_TIMESTAMP;

INSERT INTO "merchant_commercial_modules" (
  "id",
  "merchant_id",
  "mode",
  "effective_from",
  "created_at",
  "updated_at"
)
SELECT
  'merchant_module_haohao_jar_exchange',
  "id",
  'jar_exchange',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Merchant"
WHERE "merchantId" = 'MER-0029'
  AND NOT EXISTS (
    SELECT 1
    FROM "merchant_commercial_modules" AS module
    WHERE module."merchant_id" = "Merchant"."id"
      AND module."mode" = 'jar_exchange'
      AND module."effective_until" IS NULL
  );

DO $$
DECLARE
  conflicting_store RECORD;
BEGIN
  SELECT "id", "name"
  INTO conflicting_store
  FROM "stores"
  WHERE "slug" = 'mer_0029';

  IF FOUND AND (
    conflicting_store."id" <> 'store_haohao'
    OR conflicting_store."name" <> '好好寵物美容'
  ) THEN
    RAISE EXCEPTION 'mer_0029 已屬於其他店家，停止建立好好寵物美容';
  END IF;
END
$$;

INSERT INTO "stores" (
  "id",
  "name",
  "slug",
  "secret_token",
  "created_at",
  "updated_at"
)
VALUES (
  'store_haohao',
  '好好寵物美容',
  'mer_0029',
  md5(random()::TEXT || clock_timestamp()::TEXT || 'mer_0029'),
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("slug") DO NOTHING;
