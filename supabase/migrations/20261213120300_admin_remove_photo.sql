-- =============================================================================
-- Admins can remove a person's current photo (Omar, 2026-12-13).
-- The photo stops being current right away (status 'replaced'); the object is
-- deleted by the nightly purge like every other photo. Recorded in the history.
-- =============================================================================
create or replace function public.admin_remove_photo(p_application_id uuid, p_person_key text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_path  text;
begin
  if not public.is_active_approved_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  perform public.app_lock_person_photo(p_application_id, p_person_key);

  update public.application_photos p
     set status = 'replaced', replaced_at = now(), replaced_by = v_uid
   where p.application_id = p_application_id and p.person_key = p_person_key and p.status = 'active'
  returning p.storage_path into v_path;
  if v_path is null then
    return false;  -- nothing to remove
  end if;

  select u.email into v_email from auth.users u where u.id = v_uid;
  insert into public.application_revisions (
    application_id, changed_by, changed_by_email_snapshot, changed_fields, old_values, new_values)
  values (
    p_application_id, v_uid, v_email,
    array['photo:' || p_person_key],
    jsonb_build_object('photo:' || p_person_key, v_path),
    jsonb_build_object('photo:' || p_person_key, null));
  return true;
end;
$$;
revoke all on function public.admin_remove_photo(uuid, text) from public, anon;
grant execute on function public.admin_remove_photo(uuid, text) to authenticated;
