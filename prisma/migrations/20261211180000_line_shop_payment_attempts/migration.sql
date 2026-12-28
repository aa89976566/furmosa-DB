CREATE TABLE "line_shop_payment_attempts" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "payment_id" TEXT NOT NULL REFERENCES "line_shop_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "merchant_trade_no" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'opened',
  "checked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "line_shop_payment_attempts_merchant_trade_no_key"
  ON "line_shop_payment_attempts"("merchant_trade_no");
CREATE INDEX "line_shop_payment_attempts_payment_id_created_at_idx"
  ON "line_shop_payment_attempts"("payment_id", "created_at");
ALTER TABLE "line_shop_payment_attempts" ENABLE ROW LEVEL SECURITY;
