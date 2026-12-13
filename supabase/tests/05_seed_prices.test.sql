-- Fixture: 2026 prices (same values as migration 20261020022354). The schema
-- snapshot has no data, and every application insert is now priced by a trigger.
\set ON_ERROR_STOP on
\i supabase/migrations/20261020022354_membership_pricing_seed_2026.sql
