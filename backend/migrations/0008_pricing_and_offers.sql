-- Backward-compatible migration: Genuine original/offer pricing & missing catalog columns
-- Apply to STAGING FIRST: npx wrangler d1 execute motionbydk-db-staging --remote --file=migrations/0008_pricing_and_offers.sql
-- DO NOT run on production until approved.

ALTER TABLE products ADD COLUMN allow_coupons INTEGER DEFAULT 1;
ALTER TABLE products ADD COLUMN file_url TEXT;
ALTER TABLE products ADD COLUMN original_price_inr INTEGER;
ALTER TABLE products ADD COLUMN original_price_usd REAL;
ALTER TABLE products ADD COLUMN offer_price_inr INTEGER;
ALTER TABLE products ADD COLUMN offer_price_usd REAL;
ALTER TABLE products ADD COLUMN offer_start_date TEXT;
ALTER TABLE products ADD COLUMN offer_end_date TEXT;
