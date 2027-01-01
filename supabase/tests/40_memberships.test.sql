-- Tests for 20261213120000_memberships_per_person_pricing.sql
-- Runs after 10/20 in the same database (their fixtures exist: admin ...0a, employee ...0e).
\set ON_ERROR_STOP on

-- --------------------------------------------------------------- durations
do $$ begin
  if (select count(*) from public.membership_durations) <> 6 then raise exception 'expected 6 durations'; end if;
  if (select array_agg(code order by code) from public.membership_durations where not is_active)
     <> array['6months', '1year']::public.application_period[] then
    raise exception '6months and 1year must start inactive';
  end if;
  if public.app_membership_end_date('2027-01-01', 'week') <> '2027-01-07' then raise exception 'week end date'; end if;
  if public.app_membership_end_date('2027-01-01', '10-days') <> '2027-01-10' then raise exception '10-days end date'; end if;
  if public.app_membership_end_date('2027-01-01', 'month') <> '2027-01-31' then raise exception 'month end date'; end if;
  if public.app_membership_end_date('2027-01-01', '1year') <> '2027-12-31' then raise exception 'year end date'; end if;
end $$;

-- anon reads, cannot write
set role anon;
do $$ begin
  if (select count(*) from public.membership_durations) <> 6 then raise exception 'anon cannot read durations'; end if;
  begin
    update public.membership_durations set is_active = true where code = '1year';
    raise exception 'anon updated durations';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- employee: update is filtered out by RLS
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000e';
update public.membership_durations set is_active = true where code = '1year';
reset role;
do $$ begin
  if (select is_active from public.membership_durations where code = '1year') then raise exception 'employee changed a duration'; end if;
end $$;

-- admin: visibility and order only
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
update public.membership_durations set is_active = true, sort_order = 5 where code = '1year';
do $$ begin
  begin
    update public.membership_durations set duration = interval '2 days' where code = 'week';
    raise exception 'admin changed a duration length';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  if not (select is_active from public.membership_durations where code = '1year') then raise exception 'admin could not enable 1year'; end if;
  if (select updated_by_email_snapshot from public.membership_durations where code = '1year') <> 'admin@test' then
    raise exception 'duration audit not stamped';
  end if;
end $$;
update public.membership_durations set is_active = false, sort_order = 10 where code = '1year';

-- --------------------------------------------------------------- pricing quote
set role anon;
do $$
declare q jsonb;
begin
  -- one person: pack for one
  q := public.calculate_membership_quote('clubhouse_only', 'week', false);
  if (q ->> 'base_price')::numeric <> 1150 then raise exception 'pack for one: %', q; end if;

  -- 4 people same type/period = old formula (pack for two + 2 extras)
  q := public.calculate_membership_quote('clubhouse_and_beach', 'month', true, '[{},{}]');
  if (q ->> 'base_price')::numeric <> 8550 + 2 * 2100 then raise exception 'pack for two + extras: %', q; end if;
  if (q ->> 'base_price')::numeric
     <> (select base_price from public.calculate_membership_price('clubhouse_and_beach', 'month', 4)) then
    raise exception 'quote disagrees with calculate_membership_price';
  end if;

  -- mixed: C&B month pack + clubhouse-only week additional
  q := public.calculate_membership_quote('clubhouse_and_beach', 'month', true,
         '[{"period":"week","membership_type":"clubhouse_only"}]');
  if (q ->> 'base_price')::numeric <> 8550 + 450 then raise exception 'mixed quote base: %', q; end if;
  if (q ->> 'vat_amount')::numeric <> 1260 or (q ->> 'total_price')::numeric <> 10260 then raise exception 'mixed vat/total: %', q; end if;
  if jsonb_array_length(q -> 'lines') <> 2 or q -> 'lines' -> 0 ->> 'kind' <> 'pack_for_two' then raise exception 'lines: %', q; end if;

  -- additional-only (admin CRM case): everyone at the extra rate of their own type/period
  q := public.calculate_membership_quote('clubhouse_only', 'month', false,
         '[{"period":"week","membership_type":"clubhouse_and_beach"}]', true);
  if (q ->> 'base_price')::numeric <> 1050 + 950 then raise exception 'additional only: %', q; end if;

  -- rules
  begin perform public.calculate_membership_quote('clubhouse_only', 'week', false, '[{}]');
        raise exception 'additional without a pack accepted';
  exception when sqlstate 'PT422' then if sqlerrm <> 'pack_for_two_required' then raise; end if; end;
  begin perform public.calculate_membership_quote('clubhouse_only', 'week', true, '[{"period":"month"}]');
        raise exception 'longer additional accepted';
  exception when sqlstate 'PT422' then if sqlerrm <> 'additional_period_longer_than_pack' then raise; end if; end;
  begin perform public.calculate_membership_quote('clubhouse_only', 'month', true, '[{"membership_type":"clubhouse_and_beach","period":"week"}]');
        raise exception 'higher type accepted';
  exception when sqlstate 'PT422' then if sqlerrm <> 'additional_type_higher_than_pack' then raise; end if; end;
  -- beach only: pack for one / two, and what each pack covers
  q := public.calculate_membership_quote('beach_only', 'week', false);
  if (q ->> 'base_price')::numeric <> 3202 then raise exception 'beach pack for one: %', q; end if;
  q := public.calculate_membership_quote('beach_only', 'month', true, '[{}]');
  if (q ->> 'base_price')::numeric <> 11542 + 2835 then raise exception 'beach pack for two + extra: %', q; end if;
  q := public.calculate_membership_quote('clubhouse_and_beach', 'month', true, '[{"membership_type":"beach_only"}]');
  if jsonb_array_length(q -> 'lines') <> 2 then raise exception 'beach person on a C&B pack: %', q; end if;
  begin perform public.calculate_membership_quote('beach_only', 'week', true, '[{"membership_type":"clubhouse_only"}]');
        raise exception 'clubhouse person on a beach pack accepted';
  exception when sqlstate 'PT422' then if sqlerrm <> 'additional_type_higher_than_pack' then raise; end if; end;
  begin perform public.calculate_membership_quote('clubhouse_only', 'week', true, '[{"membership_type":"beach_only"}]');
        raise exception 'beach person on a clubhouse pack accepted';
  exception when sqlstate 'PT422' then if sqlerrm <> 'additional_type_higher_than_pack' then raise; end if; end;
end $$;
reset role;

-- --------------------------------------------------------------- public submission
set role service_role;
do $$
declare r jsonb;
begin
  r := public.submit_application(gen_random_uuid(),
    '{"membership_type":"clubhouse_only","period":"month","full_name":"Date Person","unit_number":"D-100",
      "start_date":"2027-03-01","partner_name":"Date Partner",
      "additional_persons":[{"name":"Kid Dated","relative":"Son","mobile":"+201000000000","period":"week"}]}',
    repeat('e', 64));
  if r ->> 'end_date' <> '2027-03-31' then raise exception 'end date not returned: %', r; end if;
  if (r -> 'additional_persons' -> 0) ?| array['period', 'relative', 'mobile'] then
    raise exception 'guest per-person keys kept: %', r -> 'additional_persons';
  end if;

  begin
    perform public.submit_application(gen_random_uuid(),
      '{"membership_type":"clubhouse_only","period":"1year","full_name":"Year Person","unit_number":"Y-100"}', repeat('e', 64));
    raise exception 'inactive duration accepted';
  exception when sqlstate 'PT422' then if sqlerrm <> 'period_unavailable' then raise; end if; end;

  begin
    perform public.submit_application(gen_random_uuid(),
      '{"membership_type":"clubhouse_only","full_name":"Solo Person","unit_number":"S-100","additional_persons":[{"name":"Kid Solo"}]}',
      repeat('e', 64));
    raise exception 'additional without partner accepted';
  exception when sqlstate 'PT422' then null; end;
end $$;
do $$
declare r jsonb;
begin
  r := public.submit_application(gen_random_uuid(),
    '{"membership_type":"beach_only","period":"month","full_name":"Beach Person","unit_number":"B-100","start_date":"2027-03-01"}',
    repeat('b', 64));
  if r ->> 'membership_type' <> 'beach_only' then raise exception 'beach submission: %', r; end if;
end $$;
reset role;

-- --------------------------------------------------------------- staff creation
-- employee: allowed, but not admin-only options
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000e';
do $$
declare r jsonb; k uuid := gen_random_uuid();
begin
  r := public.staff_create_application(k,
    '{"membership_type":"clubhouse_only","period":"week","full_name":"Emp Made","unit_number":"E-100",
      "start_date":"2027-04-01","partner_name":"Emp Partner","additional_persons":[{"name":"Emp Kid"}]}');
  if r ->> 'status' <> 'pending' or (r ->> 'persons_count')::int <> 3 then raise exception 'employee create: %', r; end if;
  -- replay returns the same row
  if public.staff_create_application(k, '{}') ->> 'id' <> r ->> 'id' then raise exception 'replay'; end if;

  begin
    perform public.staff_create_application(gen_random_uuid(),
      '{"membership_type":"clubhouse_only","period":"week","full_name":"Emp Made","unit_number":"E-100",
        "start_date":"2027-04-01","additional_only":true}');
    raise exception 'employee set additional_only';
  exception when insufficient_privilege then null; end;
  begin
    perform public.staff_create_application(gen_random_uuid(),
      '{"membership_type":"clubhouse_only","period":"month","full_name":"Emp Made","unit_number":"E-100",
        "start_date":"2027-04-01","partner_name":"Emp Partner","additional_persons":[{"name":"Emp Kid","period":"week"}]}');
    raise exception 'employee set a per-person period';
  exception when insufficient_privilege then null; end;
  begin
    perform public.staff_create_application(gen_random_uuid(),
      '{"membership_type":"clubhouse_only","period":"week","full_name":"Emp Made","unit_number":"E-100"}');
    raise exception 'missing start date accepted';
  exception when sqlstate 'PT422' then null; end;
end $$;
reset role;
do $$ begin
  if (select created_by_email_snapshot from public.applications where full_name = 'Emp Made') <> 'employee@test' then
    raise exception 'creator not stamped';
  end if;
end $$;

-- admin: per-person durations/types/dates and additional_only
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$
declare r jsonb; v_id uuid;
begin
  r := public.staff_create_application(gen_random_uuid(),
    '{"membership_type":"clubhouse_and_beach","period":"month","full_name":"Admin Made","unit_number":"M-100",
      "start_date":"2027-05-01","partner_name":"Admin Partner",
      "additional_persons":[{"name":"Week Kid","period":"week","membership_type":"clubhouse_only","start_date":"2027-05-10"}]}');
  if r -> 'additional_persons' -> 0 ->> 'period' <> 'week' then raise exception 'admin per-person period dropped'; end if;
  v_id := (r ->> 'id')::uuid;

  -- dates outside the pack
  begin
    perform public.staff_create_application(gen_random_uuid(),
      '{"membership_type":"clubhouse_and_beach","period":"month","full_name":"Admin Made","unit_number":"M-100",
        "start_date":"2027-05-01","partner_name":"Admin Partner",
        "additional_persons":[{"name":"Late Kid","period":"week","start_date":"2027-05-28"}]}');
    raise exception 'additional ending after the pack accepted';
  exception when sqlstate 'PT422' then if sqlerrm <> 'additional_dates_outside_pack' then raise; end if; end;
  begin
    perform public.staff_create_application(gen_random_uuid(),
      '{"membership_type":"clubhouse_and_beach","period":"month","full_name":"Admin Made","unit_number":"M-100",
        "start_date":"2027-05-01","partner_name":"Admin Partner",
        "additional_persons":[{"name":"Early Kid","period":"week","start_date":"2027-04-30"}]}');
    raise exception 'additional starting before the pack accepted';
  exception when sqlstate 'PT422' then if sqlerrm <> 'additional_dates_outside_pack' then raise; end if; end;

  -- additional_only: no pack, no rules
  r := public.staff_create_application(gen_random_uuid(),
    '{"membership_type":"clubhouse_only","period":"week","full_name":"Crm Person","unit_number":"C-100",
      "start_date":"2027-06-01","additional_only":true,
      "additional_persons":[{"name":"Crm Kid","period":"month","membership_type":"clubhouse_and_beach","start_date":"2027-07-01"}]}');
  if not (r ->> 'additional_only')::boolean then raise exception 'additional_only not stored'; end if;

  -- admin edit of a per-person period sends an approved application back to review
  update public.applications set status = 'approved' where id = v_id;
  update public.applications
     set additional_persons = jsonb_set(additional_persons, '{0,period}', '"10-days"')
   where id = v_id;
  if (select status from public.applications where id = v_id) <> 'pending' then
    raise exception 'per-person period change kept approval';
  end if;
  -- and a rule-breaking edit is refused
  begin
    update public.applications
       set additional_persons = jsonb_set(additional_persons, '{0,period}', '"3months"')
     where id = v_id;
    raise exception 'longer additional accepted on update';
  exception when sqlstate 'PT422' then null; end;
end $$;
reset role;

-- anon cannot create through the staff function
set role anon;
do $$ begin
  perform public.staff_create_application(gen_random_uuid(), '{}');
  raise exception 'anon used staff_create_application';
exception when insufficient_privilege then null; end $$;
reset role;

-- --------------------------------------------------------------- admin photo removal
do $$
declare v_app uuid; v_path text;
begin
  select id into v_app from public.applications where full_name = 'Admin Made' limit 1;
  v_path := v_app::text || '/applicant/' || gen_random_uuid()::text || '.webp';
  insert into public.application_photos (application_id, person_key, storage_path, status, uploaded_at)
  values (v_app, 'applicant', v_path, 'active', now());
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000e', true);
  begin
    perform public.admin_remove_photo(v_app, 'applicant');
    raise exception 'employee removed a photo';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);
  if not public.admin_remove_photo(v_app, 'applicant') then raise exception 'admin removal failed'; end if;
  if public.admin_remove_photo(v_app, 'applicant') then raise exception 'second removal reported true'; end if;
  reset role;
  if (select status from public.application_photos where storage_path = v_path) <> 'replaced' then
    raise exception 'photo still current';
  end if;
  if not exists (select 1 from public.application_revisions where application_id = v_app and 'photo:applicant' = any (changed_fields)) then
    raise exception 'removal not in history';
  end if;
end $$;

-- --------------------------------------------------------------- dashboard access in one call
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000e';
do $$ declare r record; begin
  select * into r from public.get_my_dashboard_access();
  if r.role::text <> 'employee' or not r.is_active or not r.approved then raise exception 'access row wrong: %', r; end if;
end $$;
reset role;
set role anon;
do $$ begin
  perform public.get_my_dashboard_access();
  raise exception 'anon called get_my_dashboard_access';
exception when insufficient_privilege then null; end $$;
reset role;
