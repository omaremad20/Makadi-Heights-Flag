-- =============================================================================
-- Photo retention: delete EVERY photo once a day (Omar, 2026-12-13).
--
-- Replaces the earlier policy (keep pending/approved, delete rejected/cancelled
-- after 30 days). The daily job (23:30 Africa/Cairo) now removes every photo
-- object of every application, whatever its status. Rows are kept (status
-- 'deleted') so history stays readable.
--
-- A 10-minute grace period protects uploads that are in flight while the job
-- runs; those photos go in the next night's run.
-- =============================================================================

create or replace function public.photo_delete_reason(p_photo_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select 'daily_purge'::text
  from public.application_photos p
  join public.applications a on a.id = p.application_id
  where p.id = p_photo_id
    and p.status in ('reserved', 'active', 'replaced')
    and coalesce(p.uploaded_at, p.created_at) < now() - interval '10 minutes'
    and p.storage_path like a.id::text || '/%'
$$;
revoke all on function public.photo_delete_reason(uuid) from public, anon, authenticated;
grant execute on function public.photo_delete_reason(uuid) to service_role;

-- Every eligible photo is a 'delete' (removing a missing object succeeds, so an
-- unused reservation is simply closed as deleted).
create or replace function public.photo_cleanup_candidates(p_limit int default 500)
returns table (photo_id uuid, storage_path text, action text, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.storage_path, 'delete'::text, r.reason
  from public.application_photos p
  cross join lateral (select public.photo_delete_reason(p.id) as reason) r
  where p.status in ('reserved', 'active', 'replaced')
    and r.reason is not null
  order by p.created_at
  limit greatest(1, least(p_limit, 1000))
$$;
revoke all on function public.photo_cleanup_candidates(int) from public, anon, authenticated;
grant execute on function public.photo_cleanup_candidates(int) to service_role;

create or replace function public.finish_photo_cleanup_item(
  p_photo_id uuid,
  p_action   text,
  p_object_existed boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_photo  public.application_photos;
  v_reason text;
begin
  select * into v_photo from public.application_photos where id = p_photo_id;
  if not found then return 'missing'; end if;
  perform public.app_lock_person_photo(v_photo.application_id, v_photo.person_key);
  select * into v_photo from public.application_photos where id = p_photo_id;  -- re-read under the lock

  if p_action = 'expire' then
    -- Kept for older callers; the daily purge only issues 'delete'.
    if v_photo.status <> 'reserved' then return 'skipped'; end if;
    update public.application_photos set status = 'expired' where id = p_photo_id;
    return 'expired';

  elsif p_action = 'delete' then
    -- Called only AFTER photo_cleanup_still_eligible() returned true and the
    -- Storage API removed the object.
    if v_photo.status not in ('reserved', 'active', 'replaced') then return 'skipped'; end if;
    v_reason := coalesce(public.photo_delete_reason(p_photo_id), 'eligible_at_delete_time');
    update public.application_photos
       set status = 'deleted', deleted_at = now(), delete_reason = v_reason
     where id = p_photo_id;
    return 'deleted';
  end if;
  raise exception 'invalid_action' using errcode = 'PT422';
end;
$$;
revoke all on function public.finish_photo_cleanup_item(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.finish_photo_cleanup_item(uuid, text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Job authentication and live switch, both kept in Vault.
-- The Edge Function calls these with the service role, so the shared secret
-- lives only in Vault (pg_cron reads it from there too) and never has to be
-- typed into the dashboard or stored anywhere else.
--   photo_cleanup_secret : random, >= 32 chars (sent by pg_cron as x-cleanup-secret)
--   photo_cleanup_live   : 'true' allows real deletions; anything else = dry run
-- ---------------------------------------------------------------------------
create or replace function public.photo_cleanup_authorized(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select length(s.decrypted_secret) >= 32 and p_secret = s.decrypted_secret
    from vault.decrypted_secrets s
    where s.name = 'photo_cleanup_secret'), false)
$$;
revoke all on function public.photo_cleanup_authorized(text) from public, anon, authenticated;
grant execute on function public.photo_cleanup_authorized(text) to service_role;

create or replace function public.photo_cleanup_live()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select s.decrypted_secret = 'true'
    from vault.decrypted_secrets s
    where s.name = 'photo_cleanup_live'), false)
$$;
revoke all on function public.photo_cleanup_live() from public, anon, authenticated;
grant execute on function public.photo_cleanup_live() to service_role;
