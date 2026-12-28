-- Add the first confirmed payment timestamp for ordinary orders.
-- Historical rows remain NULL; this migration does not infer or backfill payment times.

ALTER TABLE "Order" ADD COLUMN "paid_at" TIMESTAMP(3);

CREATE INDEX "Order_source_paymentStatus_paid_at_idx"
ON "Order"("source", "paymentStatus", "paid_at");
