-- store-service initial schema. Own database; user ids are references to
-- auth/user-service identities, with no cross-service foreign keys.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS stores (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL,
  description         TEXT,
  logo_media_id       UUID,
  status              TEXT NOT NULL DEFAULT 'pending_review'
                      CHECK (status IN ('pending_review','active','suspended','closed')),
  commission_rate_bps INTEGER NOT NULL DEFAULT 1000
                      CHECK (commission_rate_bps BETWEEN 0 AND 5000),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS store_members (
  store_id   UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('owner','manager','staff','delivery')),
  invited_by UUID,
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_store_members_user ON store_members (user_id);

CREATE TABLE IF NOT EXISTS seller_applications (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id   UUID NOT NULL,
  proposed_store_name TEXT NOT NULL,
  trade_license_ref   TEXT,
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','approved','rejected')),
  reviewed_by         UUID,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Transactional outbox (see src/events/outbox.ts).
CREATE TABLE IF NOT EXISTS outbox_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type   TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload      JSONB NOT NULL,
  occurred_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_outbox_unpublished
  ON outbox_events (occurred_at) WHERE published_at IS NULL;
