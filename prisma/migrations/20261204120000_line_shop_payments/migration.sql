CREATE TABLE "line_shop_payments" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "order_id" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "line_user_id" TEXT NOT NULL,
  "merchant_trade_no" TEXT NOT NULL,
  "provider_trade_no" TEXT,
  "amount" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ready',
  "expires_at" TIMESTAMP(3) NOT NULL,
  "paid_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "line_shop_payments_order_id_key" ON "line_shop_payments"("order_id");
CREATE UNIQUE INDEX "line_shop_payments_merchant_trade_no_key" ON "line_shop_payments"("merchant_trade_no");
CREATE UNIQUE INDEX "line_shop_payments_provider_trade_no_key" ON "line_shop_payments"("provider_trade_no");
ALTER TABLE "line_shop_payments" ENABLE ROW LEVEL SECURITY;
