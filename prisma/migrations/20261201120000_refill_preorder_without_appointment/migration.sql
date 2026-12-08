ALTER TABLE "refill_orders"
  ALTER COLUMN "appointment_id" DROP NOT NULL,
  ADD COLUMN "requested_flavour_id" TEXT;

CREATE INDEX "refill_orders_requested_flavour_id_idx"
  ON "refill_orders"("requested_flavour_id");

ALTER TABLE "refill_orders"
  ADD CONSTRAINT "refill_orders_requested_flavour_id_fkey"
  FOREIGN KEY ("requested_flavour_id") REFERENCES "refill_flavours"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

UPDATE "refill_flavours"
SET "is_active" = FALSE
WHERE "code" NOT IN ('bang-bang-beef', 'veggie-chicken', 'crispy-duck');

INSERT INTO "refill_flavours"
  ("id", "code", "name", "weight_grams", "image_url", "is_active", "sort_order", "created_at", "updated_at")
VALUES
  ('refill_bang_bang_beef', 'bang-bang-beef', '棒棒牛', 0, '/line/refill/intro-products.png', TRUE, 1, NOW(), NOW()),
  ('refill_veggie_chicken', 'veggie-chicken', '菜菜雞', 0, '/line/refill/intro-products.png', TRUE, 2, NOW(), NOW()),
  ('refill_crispy_duck', 'crispy-duck', '脆脆鴨', 27, '/line/refill/intro-products.png', TRUE, 3, NOW(), NOW())
ON CONFLICT ("code") DO UPDATE SET
  "name" = EXCLUDED."name",
  "weight_grams" = EXCLUDED."weight_grams",
  "image_url" = EXCLUDED."image_url",
  "is_active" = TRUE,
  "sort_order" = EXCLUDED."sort_order",
  "updated_at" = NOW();
