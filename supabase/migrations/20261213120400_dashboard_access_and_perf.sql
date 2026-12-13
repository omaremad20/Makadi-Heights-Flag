-- =============================================================================
-- Performance / advisor fixes (2026-12-13). No behaviour change.
--   1. get_my_dashboard_access(): role + is_active + approved in ONE call, so the
--      Next.js proxy needs one database round trip per dashboard request
--      instead of two (get_my_access_status + profiles select).
--   2. profiles policies: auth.uid() / helper calls wrapped in (select ...) so
--      they are evaluated once per query, not once per row (advisor 0003).
--      The conditions are unchanged.
--   3. pg_net moved out of the public schema (advisor 0014). Its functions live
--      in the `net` schema either way, so callers are unaffected.
-- =============================================================================

create or replace function public.get_my_dashboard_access()
returns table (role public.user_role, is_active boolean, approved boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select p.role, p.is_active, p.approved
  from public.profiles p
  where p.id = (select auth.uid());
$$;
revoke all on function public.get_my_dashboard_access() from public, anon;
grant execute on function public.get_my_dashboard_access() to authenticated;

alter policy profiles_select on public.profiles
  using ((((select auth.uid()) = id) and (select public.is_active_approved())) or (select public.is_admin()));

alter policy profiles_update on public.profiles
  using ((((select auth.uid()) = id) and (select public.is_active_approved()))
         or ((select public.is_admin()) and role = 'employee'::public.user_role))
  with check (((select auth.uid()) = id) or ((select public.is_admin()) and id <> (select auth.uid())));

-- pg_net is not relocatable: recreate it in the extensions schema. Pending
-- requests are dropped (there are none outside the nightly 23:30 run).
do $$
begin
  if exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace
             where e.extname = 'pg_net' and n.nspname = 'public') then
    drop extension pg_net;
    create extension pg_net with schema extensions;
  end if;
end $$;
