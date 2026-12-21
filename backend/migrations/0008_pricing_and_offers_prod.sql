-- Production-safe backward-compatible migration for Motion By DK
-- Checked read-only against production PRAGMA table_info(products) on 2026-12-21:
--   `allow_coupons` (INTEGER DEFAULT 1) and `file_url` (TEXT) ALREADY EXIST in production.
--   Only the 6 pricing/offer columns below are missing in production.
-- DO NOT run on production until approved.

ALTER TABLE products ADD COLUMN original_price_inr INTEGER;
ALTER TABLE products ADD COLUMN original_price_usd REAL;
ALTER TABLE products ADD COLUMN offer_price_inr INTEGER;
ALTER TABLE products ADD COLUMN offer_price_usd REAL;
ALTER TABLE products ADD COLUMN offer_start_date TEXT;
ALTER TABLE products ADD COLUMN offer_end_date TEXT;
