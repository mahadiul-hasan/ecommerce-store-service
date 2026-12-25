-- Proto fields Phase 1 domain/DB did not have (store.proto): owner,
-- logo/banner URLs, contact details, address, explicit member permissions.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS owner_user_id UUID;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS banner_url TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS contact_email TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS contact_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '';
UPDATE stores s SET owner_user_id = m.user_id
  FROM store_members m
 WHERE m.store_id = s.id AND m.role = 'owner' AND s.owner_user_id IS NULL;
ALTER TABLE store_members
  ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '[]'::jsonb;
