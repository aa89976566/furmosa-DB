-- No backfill. The backend owns both tables. No policies for browser roles.
CREATE TABLE member_pet_books (
  id TEXT PRIMARY KEY,
  customer_id TEXT UNIQUE REFERENCES "Customer"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  revision TEXT NOT NULL,
  pets JSONB NOT NULL CHECK (jsonb_typeof(pets) = 'array' AND jsonb_array_length(pets) <= 12),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE member_pet_bindings (
  book_id TEXT PRIMARY KEY REFERENCES member_pet_books(id) ON DELETE CASCADE ON UPDATE CASCADE,
  line_user_id TEXT UNIQUE CHECK (length(trim(line_user_id)) > 0),
  shopify_customer_id TEXT UNIQUE CHECK (shopify_customer_id ~ '^gid://shopify/Customer/[0-9]+$'),
  linked_at TIMESTAMPTZ(3),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (line_user_id IS NOT NULL OR shopify_customer_id IS NOT NULL),
  CHECK ((linked_at IS NOT NULL) = (line_user_id IS NOT NULL AND shopify_customer_id IS NOT NULL))
);

ALTER TABLE member_pet_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_pet_bindings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON member_pet_books, member_pet_bindings FROM PUBLIC;

-- Supabase may grant privileges to these roles by default. Local CI has neither.
DO $pet_access$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON member_pet_books, member_pet_bindings FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON member_pet_books, member_pet_bindings FROM authenticated;
  END IF;
END
$pet_access$;
