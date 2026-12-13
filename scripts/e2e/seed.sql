-- E2E fixtures on the LOCAL test database only.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@e2e.test', '{"full_name":"Ada Admin"}'),
  ('00000000-0000-0000-0000-0000000000e1', 'employee@e2e.test', '{"full_name":"Eve Employee"}');

update public.profiles set role = 'admin', approved = true, is_active = true, full_name = 'Ada Admin'
 where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set approved = true, is_active = true, full_name = 'Eve Employee'
 where id = '00000000-0000-0000-0000-0000000000e1';

insert into public.sea (flag) values ('blue');

insert into public.site_settings (key, value, is_public)
values ('menu', '{"bucket":"menu","path":"Menu_Serenity_2026.pdf"}', true)
on conflict (key) do nothing;

-- real 2026 prices (same rows as production), so totals can be checked against the price lists
\i supabase/migrations/20261020022354_membership_pricing_seed_2026.sql
