-- Additive-only foundation for immutable financial facts.
-- No existing rows are backfilled and no legacy columns are changed.

CREATE TABLE "financial_events" (
    "id" TEXT NOT NULL,
    "order_id" TEXT,
    "refill_order_id" TEXT,
    "merchant_id" TEXT,
    "source_kind" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "amount_twd" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'TWD',
    "idempotency_key" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" TEXT,
    "metadata" JSONB NOT NULL,
    "reverses_event_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "financial_events_exactly_one_source" CHECK (
      ("order_id" IS NOT NULL AND "refill_order_id" IS NULL)
      OR
      ("order_id" IS NULL AND "refill_order_id" IS NOT NULL)
    ),
    CONSTRAINT "financial_events_twd_only" CHECK ("currency" = 'TWD'),
    CONSTRAINT "financial_events_not_self_reversing" CHECK ("reverses_event_id" IS NULL OR "reverses_event_id" <> "id")
);

-- Server-only accounting facts must never be exposed through Supabase's
-- public Data API. RLS without policies is defense in depth; explicit
-- revokes also handle projects whose default privileges expose API roles.
ALTER TABLE "financial_events" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public."financial_events" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public."financial_events" FROM authenticated;
  END IF;
END;
$$;

CREATE UNIQUE INDEX "financial_events_idempotency_key_key"
ON "financial_events"("idempotency_key");

CREATE UNIQUE INDEX "financial_events_reverses_event_id_key"
ON "financial_events"("reverses_event_id");

CREATE INDEX "financial_events_order_id_occurred_at_idx"
ON "financial_events"("order_id", "occurred_at");

CREATE INDEX "financial_events_refill_order_id_occurred_at_idx"
ON "financial_events"("refill_order_id", "occurred_at");

CREATE INDEX "financial_events_merchant_id_occurred_at_idx"
ON "financial_events"("merchant_id", "occurred_at");

CREATE INDEX "financial_events_source_kind_event_type_occurred_at_idx"
ON "financial_events"("source_kind", "event_type", "occurred_at");

ALTER TABLE "financial_events"
ADD CONSTRAINT "financial_events_order_id_fkey"
FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "financial_events"
ADD CONSTRAINT "financial_events_refill_order_id_fkey"
FOREIGN KEY ("refill_order_id") REFERENCES "refill_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "financial_events"
ADD CONSTRAINT "financial_events_merchant_id_fkey"
FOREIGN KEY ("merchant_id") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "financial_events"
ADD CONSTRAINT "financial_events_reverses_event_id_fkey"
FOREIGN KEY ("reverses_event_id") REFERENCES "financial_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION validate_financial_event_insert()
RETURNS TRIGGER AS $$
DECLARE
  source_merchant_id TEXT;
  original_event "financial_events"%ROWTYPE;
BEGIN
  IF NEW."refill_order_id" IS NOT NULL THEN
    IF NEW."source_kind" <> 'refill' THEN
      RAISE EXCEPTION 'refill order financial events must use source_kind=refill';
    END IF;
    SELECT "merchant_id" INTO source_merchant_id
    FROM public."refill_orders"
    WHERE "id" = NEW."refill_order_id";
  ELSE
    IF NEW."source_kind" = 'refill' THEN
      RAISE EXCEPTION 'source_kind=refill requires refill_order_id';
    END IF;
    SELECT "merchantId" INTO source_merchant_id
    FROM public."Order"
    WHERE "id" = NEW."order_id";
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'financial event source order does not exist';
  END IF;
  IF NEW."merchant_id" IS DISTINCT FROM source_merchant_id THEN
    RAISE EXCEPTION 'financial event merchant must match its source order';
  END IF;

  IF NEW."reverses_event_id" IS NOT NULL THEN
    SELECT * INTO original_event
    FROM public."financial_events"
    WHERE "id" = NEW."reverses_event_id";

    IF NOT FOUND THEN
      RAISE EXCEPTION 'financial event to reverse does not exist';
    END IF;
    IF original_event."event_type" = 'reversal' THEN
      RAISE EXCEPTION 'a reversal event cannot itself be reversed';
    END IF;
    IF NEW."event_type" <> 'reversal' THEN
      RAISE EXCEPTION 'events with reverses_event_id must use event_type=reversal';
    END IF;
    IF NEW."order_id" IS DISTINCT FROM original_event."order_id"
      OR NEW."refill_order_id" IS DISTINCT FROM original_event."refill_order_id"
      OR NEW."merchant_id" IS DISTINCT FROM original_event."merchant_id"
      OR NEW."source_kind" IS DISTINCT FROM original_event."source_kind"
      OR NEW."currency" IS DISTINCT FROM original_event."currency" THEN
      RAISE EXCEPTION 'reversal event must retain the original source and merchant';
    END IF;
    IF NEW."amount_twd" <> -original_event."amount_twd" THEN
      RAISE EXCEPTION 'reversal amount must exactly negate the original event';
    END IF;
  ELSIF NEW."event_type" = 'reversal' THEN
    RAISE EXCEPTION 'reversal events require reverses_event_id';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

CREATE TRIGGER "financial_events_validate_insert"
BEFORE INSERT ON "financial_events"
FOR EACH ROW EXECUTE FUNCTION validate_financial_event_insert();

CREATE OR REPLACE FUNCTION prevent_financial_event_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'financial_events are append-only; create a reversal event instead';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "financial_events_append_only"
BEFORE UPDATE OR DELETE ON "financial_events"
FOR EACH ROW EXECUTE FUNCTION prevent_financial_event_mutation();
