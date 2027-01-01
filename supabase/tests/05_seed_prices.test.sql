-- Fixture: 2026 prices (same values as migration 20261020022354). The schema
-- snapshot has no data, and every application insert is now priced by a trigger.
\set ON_ERROR_STOP on
\i supabase/migrations/20261020022354_membership_pricing_seed_2026.sql

-- The suites assert totals against this fixture; mirror it onto the current
-- season for the clubhouse types (Beach Only keeps the real 2027 rows).
update public.membership_prices c
   set pack_for_one = f.pack_for_one, pack_for_two = f.pack_for_two, extra_person = f.extra_person
  from public.membership_prices f
 where c.season_year = 2027 and f.season_year = 2026
   and c.membership_type = f.membership_type and c.period = f.period
   and c.membership_type <> 'beach_only';
