-- =============================================================================
-- 2027 season + Beach Only memberships.
--
--   * Beach Only becomes a selectable membership and now has a pack for one.
--   * 2027 price rows (official 2027 price lists). 2026 rows are left untouched.
--   * Additional persons: same membership as the pack; a Clubhouse & Beach pack
--     may also add Clubhouse Only or Beach Only persons.
--   * Pricing functions default to season 2027.
--
-- Backward compatible with the currently deployed frontend. Apply BEFORE
-- deploying the 2027 frontend.
-- =============================================================================

alter table public.membership_prices drop constraint if exists beach_only_no_pack_for_one;
alter table public.membership_prices drop constraint if exists other_types_need_pack_for_one;
alter table public.membership_prices drop constraint if exists membership_prices_pack_for_one_chk;
-- Only the pre-2027 Beach Only rows may lack a pack for one.
alter table public.membership_prices add constraint membership_prices_pack_for_one_chk check (
  case when pack_for_one is null then membership_type = 'beach_only' and season_year < 2027
       else pack_for_one > 0 end);

insert into public.membership_prices
  (season_year, membership_type, period, pack_for_one, pack_for_two, extra_person)
values
  (2027, 'clubhouse_only', '1year', 9875, 15187, 2250),
  (2027, 'clubhouse_only', '6months', 6812, 10500, 1875),
  (2027, 'clubhouse_only', '3months', 5187, 8187, 1562),
  (2027, 'clubhouse_only', 'month', 3500, 5312, 1312),
  (2027, 'clubhouse_only', '10-days', 2062, 3250, 812),
  (2027, 'clubhouse_only', 'week', 1437, 2250, 562),
  (2027, 'beach_only', '1year', 21323, 32805, 4961),
  (2027, 'beach_only', '6months', 14654, 22545, 4050),
  (2027, 'beach_only', '3months', 11187, 17212, 3510),
  (2027, 'beach_only', 'month', 7502, 11542, 2835),
  (2027, 'beach_only', '10-days', 4563, 7020, 1822),
  (2027, 'beach_only', 'week', 3202, 4927, 1282),
  (2027, 'clubhouse_and_beach', '1year', 23625, 36450, 5512),
  (2027, 'clubhouse_and_beach', '6months', 15975, 25050, 4500),
  (2027, 'clubhouse_and_beach', '3months', 12375, 19125, 3900),
  (2027, 'clubhouse_and_beach', 'month', 8175, 12825, 3150),
  (2027, 'clubhouse_and_beach', '10-days', 4950, 7800, 2025),
  (2027, 'clubhouse_and_beach', 'week', 3450, 5475, 1425)
on conflict (season_year, membership_type, period) do update
  set pack_for_one = excluded.pack_for_one,
      pack_for_two = excluded.pack_for_two,
      extra_person = excluded.extra_person;

alter table public.applications drop constraint if exists applications_membership_type_chk;
alter table public.applications add constraint applications_membership_type_chk
  check (membership_type is null or membership_type in ('clubhouse_only', 'beach_only', 'clubhouse_and_beach'));

CREATE OR REPLACE FUNCTION public.app_membership_rank(p_type text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case p_type when 'clubhouse_only' then 1 when 'beach_only' then 2 when 'clubhouse_and_beach' then 3 end
$function$;

CREATE OR REPLACE FUNCTION public.app_valid_additional_persons(j jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  select case
    when j is null then true
    when jsonb_typeof(j) <> 'array' then false
    when jsonb_array_length(j) = 0 then false
    else coalesce((
      select bool_and(coalesce(
        case when jsonb_typeof(e) <> 'object' then false else
          not exists (select 1 from jsonb_object_keys(e) k
                      where k not in ('id', 'name', 'relative', 'mobile',
                                      'period', 'membership_type', 'start_date'))
          and (not (e ? 'id')
               or (jsonb_typeof(e -> 'id') = 'string'
                   and public.app_is_uuid_text(e ->> 'id')))
          and jsonb_typeof(e -> 'name') = 'string'
          and public.app_is_person_name2(e ->> 'name')
          and (not (e ? 'relative')
               or (jsonb_typeof(e -> 'relative') = 'string'
                   and (e ->> 'relative') = btrim(e ->> 'relative')
                   and char_length(e ->> 'relative') between 3 and 32
                   and (e ->> 'relative') !~ '[[:cntrl:]]'))
          and (not (e ? 'mobile')
               or (jsonb_typeof(e -> 'mobile') = 'string'
                   and public.app_is_e164_shape(e ->> 'mobile')))
          and (not (e ? 'period')
               or (jsonb_typeof(e -> 'period') = 'string'
                   and (e ->> 'period') in ('week', '10-days', 'month', '3months', '6months', '1year')))
          and (not (e ? 'membership_type')
               or (jsonb_typeof(e -> 'membership_type') = 'string'
                   and (e ->> 'membership_type') in ('clubhouse_only', 'beach_only', 'clubhouse_and_beach')))
          and (not (e ? 'start_date')
               or (jsonb_typeof(e -> 'start_date') = 'string'
                   and public.app_is_iso_date(e ->> 'start_date')))
        end, false))
      from jsonb_array_elements(j) as t(e)
    ), false)
    and (
      select count(e ->> 'id') = count(distinct e ->> 'id')
      from jsonb_array_elements(j) as t(e)
    )
  end
$function$;

CREATE OR REPLACE FUNCTION public.calculate_membership_quote(p_membership_type text, p_period application_period, p_has_partner boolean, p_additional jsonb DEFAULT NULL::jsonb, p_additional_only boolean DEFAULT false, p_season_year integer DEFAULT 2027)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_items  jsonb := '[]'::jsonb;  -- one entry per priced person, grouped at the end
  v_e      jsonb;
  v_type   text;
  v_period public.application_period;
  v_price  numeric;
  v_people int;
  v_lines  jsonb;
  v_base   numeric;
  v_vat    numeric;
begin
  if p_membership_type is null or p_period is null or p_has_partner is null then
    raise exception 'membership_type_period_required' using errcode = 'PT422';
  end if;
  if p_membership_type not in ('clubhouse_only', 'beach_only', 'clubhouse_and_beach') then
    raise exception 'invalid_membership_type' using errcode = 'PT422';
  end if;
  if p_additional is not null and jsonb_typeof(p_additional) not in ('array', 'null') then
    raise exception 'invalid_additional_persons' using errcode = 'PT422';
  end if;
  if p_additional is not null and jsonb_typeof(p_additional) = 'null' then
    p_additional := null;
  end if;

  v_people := 1 + case when p_has_partner then 1 else 0 end
                + coalesce(jsonb_array_length(p_additional), 0);
  if v_people > 22 then
    raise exception 'too_many_people' using errcode = 'PT422';
  end if;

  if coalesce(p_additional_only, false) then
    -- Everyone at the additional rate of their own type and period.
    v_items := v_items || jsonb_build_array(jsonb_build_object('kind', 'additional', 't', p_membership_type, 'p', p_period));
    if p_has_partner then
      v_items := v_items || jsonb_build_array(jsonb_build_object('kind', 'additional', 't', p_membership_type, 'p', p_period));
    end if;
  elsif not p_has_partner then
    if coalesce(jsonb_array_length(p_additional), 0) > 0 then
      raise exception 'pack_for_two_required' using errcode = 'PT422';
    end if;
    v_items := jsonb_build_array(jsonb_build_object('kind', 'pack_for_one', 't', p_membership_type, 'p', p_period));
  else
    v_items := jsonb_build_array(jsonb_build_object('kind', 'pack_for_two', 't', p_membership_type, 'p', p_period));
  end if;

  for v_e in select value from jsonb_array_elements(coalesce(p_additional, '[]'::jsonb)) loop
    if jsonb_typeof(v_e) <> 'object' then
      raise exception 'invalid_additional_persons' using errcode = 'PT422';
    end if;
    v_type := coalesce(nullif(v_e ->> 'membership_type', ''), p_membership_type);
    if v_type not in ('clubhouse_only', 'beach_only', 'clubhouse_and_beach') then
      raise exception 'invalid_membership_type' using errcode = 'PT422';
    end if;
    begin
      v_period := coalesce(nullif(v_e ->> 'period', ''), p_period::text)::public.application_period;
    exception when invalid_text_representation then
      raise exception 'invalid_period' using errcode = 'PT422';
    end;

    if not coalesce(p_additional_only, false) then
      if public.app_period_days(v_period) > public.app_period_days(p_period) then
        raise exception 'additional_period_longer_than_pack' using errcode = 'PT422';
      end if;
      -- Clubhouse Only and Beach Only do not include each other.
      if v_type <> p_membership_type and p_membership_type <> 'clubhouse_and_beach' then
        raise exception 'additional_type_higher_than_pack' using errcode = 'PT422';
      end if;
    end if;
    v_items := v_items || jsonb_build_array(jsonb_build_object('kind', 'additional', 't', v_type, 'p', v_period));
  end loop;

  -- Price every group (kind + type + period) from the price table.
  select jsonb_agg(jsonb_build_object(
           'kind', g.kind, 'membership_type', g.t, 'period', g.p,
           'quantity', g.qty, 'unit_price', g.unit, 'amount', g.unit * g.qty)
           order by g.ord, public.app_membership_rank(g.t) desc, public.app_period_days(g.p::public.application_period) desc),
         sum(g.unit * g.qty)
    into v_lines, v_base
    from (
      select s.kind, s.t, s.p, s.qty,
             case s.kind when 'pack_for_one' then 1 when 'pack_for_two' then 2 else 3 end as ord,
             (select case s.kind
                       when 'pack_for_one' then m.pack_for_one
                       when 'pack_for_two' then m.pack_for_two
                       else m.extra_person end
                from public.membership_prices m
               where m.season_year = p_season_year
                 and m.membership_type = s.t::public.membership_type
                 and m.period = s.p::public.application_period) as unit
        from (
          select i ->> 'kind' as kind, i ->> 't' as t, i ->> 'p' as p, count(*)::int as qty
            from jsonb_array_elements(v_items) as x(i)
           group by 1, 2, 3
        ) s
    ) g;

  if exists (select 1 from jsonb_array_elements(v_lines) l where jsonb_typeof(l -> 'unit_price') = 'null') then
    raise exception 'no_price' using errcode = 'PT422';
  end if;

  v_vat := round(v_base * 0.14, 2);
  return jsonb_build_object(
    'people', v_people,
    'lines', v_lines,
    'base_price', v_base,
    'vat_rate', 0.14,
    'vat_amount', v_vat,
    'total_price', v_base + v_vat);
end;
$function$;

CREATE OR REPLACE FUNCTION public.calculate_membership_price(p_membership_type membership_type, p_period application_period, p_people integer, p_season_year integer DEFAULT 2027)
 RETURNS TABLE(base_price numeric, vat_rate numeric, vat_amount numeric, total_price numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_one numeric; v_two numeric; v_extra numeric; v_base numeric; v_vat numeric;
begin
  if p_membership_type is null or p_period is null or p_people is null or p_season_year is null then
    raise exception 'membership type, period, people and season are required' using errcode = '22004';
  end if;
  if p_people < 1 or p_people > 22 then   -- business rule: 1..22 people per membership
    raise exception 'people must be between 1 and 22' using errcode = '22023';
  end if;

  select m.pack_for_one, m.pack_for_two, m.extra_person into v_one, v_two, v_extra
    from public.membership_prices m
   where m.season_year = p_season_year and m.membership_type = p_membership_type and m.period = p_period;
  if not found then   -- also covers unsupported seasons
    raise exception 'no price for % / % / %', p_season_year, p_membership_type, p_period using errcode = 'P0002';
  end if;

  v_base := case when p_people = 1 then v_one else v_two + (p_people - 2) * v_extra end;
  if v_base is null then raise exception 'no pack-for-one price for this membership' using errcode = '22023'; end if;
  v_vat := round(v_base * 0.14, 2);
  return query select v_base, 0.14::numeric, v_vat, v_base + v_vat;
end $function$;

CREATE OR REPLACE FUNCTION public.calculate_application_price(p_application_id uuid, p_membership_type membership_type, p_season_year integer DEFAULT 2027)
 RETURNS TABLE(people integer, base_price numeric, vat_rate numeric, vat_amount numeric, total_price numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare a record; v_people int;
begin
  select period, partner_name, additional_persons into a
    from public.applications where id = p_application_id;
  if not found then raise exception 'application not found or not accessible'; end if;
  v_people := public.application_headcount(a.partner_name, a.additional_persons);
  return query select v_people, c.base_price, c.vat_rate, c.vat_amount, c.total_price
    from public.calculate_membership_price(p_membership_type, a.period, v_people, p_season_year) c;
end $function$;

CREATE OR REPLACE FUNCTION public.submit_application(p_idempotency_key uuid, p_payload jsonb, p_ip_hash text, p_max_requests integer DEFAULT 10, p_window_seconds integer DEFAULT 3600)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_allowed constant text[] := array[
    'period','membership_type','user_type','full_name','unit_number','mobile','email',
    'nationality','partner_name','partner_nationality','partner_mobile','partner_email',
    'additional_persons','persons_count','start_date'];
  v_key        text;
  v_period     public.application_period;
  v_user_type  public.application_user_type;
  v_membership text;
  v_full_name  text;
  v_unit       text;
  v_mobile     text;
  v_email      text;
  v_nat        text;
  v_p_name     text;
  v_p_nat      text;
  v_p_mobile   text;
  v_p_email    text;
  v_start_raw  text;
  v_start      date;
  v_ap         jsonb;
  v_pc_raw     jsonb;
  v_headcount  integer;
  v_window     timestamptz;
  v_count      integer;
  v_row        public.applications;
begin
  if p_idempotency_key is null then
    raise exception 'idempotency_key_required' using errcode = 'PT422';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'payload_must_be_object' using errcode = 'PT422';
  end if;
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_client_key' using errcode = 'PT422';
  end if;
  if p_max_requests is null or p_max_requests < 1
     or p_window_seconds is null or p_window_seconds not between 60 and 86400 then
    raise exception 'invalid_rate_limit_parameters' using errcode = 'PT422';
  end if;

  for v_key in select jsonb_object_keys(p_payload) loop
    if not (v_key = any (v_allowed)) then
      raise exception 'unknown_field' using errcode = 'PT422', detail = v_key;
    end if;
  end loop;

  begin
    v_period := coalesce(public.app_payload_text(p_payload, 'period'), 'week')::public.application_period;
  exception when invalid_text_representation then
    raise exception 'invalid_period' using errcode = 'PT422';
  end;
  begin
    v_user_type := public.app_payload_text(p_payload, 'user_type')::public.application_user_type;
  exception when invalid_text_representation then
    raise exception 'invalid_user_type' using errcode = 'PT422';
  end;

  v_membership := public.app_payload_text(p_payload, 'membership_type');
  if v_membership is null then
    raise exception 'membership_type_required' using errcode = 'PT422';
  end if;
  if v_membership not in ('clubhouse_only', 'beach_only', 'clubhouse_and_beach') then
    raise exception 'invalid_membership_type' using errcode = 'PT422';
  end if;

  v_start_raw := public.app_payload_text(p_payload, 'start_date');
  if v_start_raw is not null then
    if not public.app_is_iso_date(v_start_raw) then
      raise exception 'invalid_start_date' using errcode = 'PT422';
    end if;
    v_start := v_start_raw::date;
  end if;

  v_full_name := public.app_payload_text(p_payload, 'full_name', true);
  v_unit      := public.app_payload_text(p_payload, 'unit_number');
  v_mobile    := public.app_payload_text(p_payload, 'mobile');
  v_email     := public.app_payload_text(p_payload, 'email');
  v_nat       := public.app_payload_text(p_payload, 'nationality');
  v_p_name    := public.app_payload_text(p_payload, 'partner_name', true);
  v_p_nat     := public.app_payload_text(p_payload, 'partner_nationality');
  v_p_mobile  := public.app_payload_text(p_payload, 'partner_mobile');
  v_p_email   := public.app_payload_text(p_payload, 'partner_email');

  -- Guests cannot set per-person durations, types or dates.
  v_ap := public.app_payload_persons(p_payload -> 'additional_persons', false);

  begin
    v_headcount := public.application_headcount(v_p_name, v_ap);
  exception when sqlstate '22023' then
    raise exception 'invalid_additional_persons' using errcode = 'PT422';
  end;

  v_pc_raw := p_payload -> 'persons_count';
  if v_pc_raw is not null and jsonb_typeof(v_pc_raw) <> 'null' then
    if jsonb_typeof(v_pc_raw) <> 'number' or (v_pc_raw #>> '{}') !~ '^[0-9]{1,3}$' then
      raise exception 'invalid_persons_count' using errcode = 'PT422';
    end if;
    if (v_pc_raw #>> '{}')::int <> v_headcount then
      raise exception 'persons_count_mismatch' using errcode = 'PT422';
    end if;
  end if;

  select * into v_row from public.applications where idempotency_key = p_idempotency_key;

  if not found then
    perform public.app_require_active_periods(v_period, v_ap);

    v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

    insert into public.application_submit_rate_limits as r (ip_hash, window_start, request_count)
    values (p_ip_hash, v_window, 1)
    on conflict (ip_hash, window_start)
      do update set request_count = r.request_count + 1
    returning r.request_count into v_count;

    if v_count > p_max_requests then
      raise exception 'rate_limit_exceeded' using errcode = 'PT429',
        hint = (ceil(extract(epoch from (v_window + make_interval(secs => p_window_seconds) - now()))))::int::text;
    end if;

    if random() < 0.02 then
      delete from public.application_submit_rate_limits
       where window_start < now() - interval '2 days';
    end if;

    insert into public.applications (
      idempotency_key, period, membership_type, user_type, full_name, unit_number,
      mobile, email, nationality, partner_name, partner_nationality,
      partner_mobile, partner_email, additional_persons, persons_count, status, start_date)
    values (
      p_idempotency_key, v_period, v_membership, v_user_type, v_full_name, v_unit,
      v_mobile, v_email, v_nat, v_p_name, v_p_nat,
      v_p_mobile, v_p_email, v_ap, v_headcount, 'pending', v_start)
    on conflict (idempotency_key) do nothing;

    select * into v_row from public.applications where idempotency_key = p_idempotency_key;
  end if;

  if v_row.full_name is distinct from v_full_name
     or v_row.unit_number is distinct from v_unit
     or lower(v_row.email) is distinct from lower(v_email) then
    raise exception 'idempotency_key_conflict' using errcode = 'PT409';
  end if;

  return public.app_application_json(v_row);
end;
$function$;

CREATE OR REPLACE FUNCTION public.staff_create_application(p_idempotency_key uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_allowed constant text[] := array[
    'period','membership_type','user_type','full_name','unit_number',
    'partner_name','additional_persons','start_date','additional_only'];
  v_uid        uuid := auth.uid();
  v_is_admin   boolean;
  v_email      text;
  v_key        text;
  v_period     public.application_period;
  v_user_type  public.application_user_type;
  v_membership text;
  v_full_name  text;
  v_unit       text;
  v_p_name     text;
  v_start_raw  text;
  v_add_only   boolean := false;
  v_ap         jsonb;
  v_headcount  integer;
  v_row        public.applications;
begin
  if v_uid is null or not public.is_active_approved()
     or not exists (select 1 from public.profiles p
                     where p.id = v_uid and p.role in ('admin', 'employee')) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  v_is_admin := public.is_active_approved_admin();

  if p_idempotency_key is null then
    raise exception 'idempotency_key_required' using errcode = 'PT422';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'payload_must_be_object' using errcode = 'PT422';
  end if;
  for v_key in select jsonb_object_keys(p_payload) loop
    if not (v_key = any (v_allowed)) then
      raise exception 'unknown_field' using errcode = 'PT422', detail = v_key;
    end if;
  end loop;

  -- Replays return the caller's own earlier result.
  select * into v_row from public.applications where idempotency_key = p_idempotency_key;
  if found then
    if v_row.created_by is distinct from v_uid then
      raise exception 'idempotency_key_conflict' using errcode = 'PT409';
    end if;
    return public.app_application_json(v_row);
  end if;

  begin
    v_period := public.app_payload_text(p_payload, 'period')::public.application_period;
  exception when invalid_text_representation then
    raise exception 'invalid_period' using errcode = 'PT422';
  end;
  if v_period is null then
    raise exception 'period_required' using errcode = 'PT422';
  end if;
  begin
    v_user_type := public.app_payload_text(p_payload, 'user_type')::public.application_user_type;
  exception when invalid_text_representation then
    raise exception 'invalid_user_type' using errcode = 'PT422';
  end;
  v_membership := public.app_payload_text(p_payload, 'membership_type');
  if v_membership is null or v_membership not in ('clubhouse_only', 'beach_only', 'clubhouse_and_beach') then
    raise exception 'invalid_membership_type' using errcode = 'PT422';
  end if;

  v_start_raw := public.app_payload_text(p_payload, 'start_date');
  if v_start_raw is null or not public.app_is_iso_date(v_start_raw) then
    raise exception 'start_date_required' using errcode = 'PT422';
  end if;

  if p_payload ? 'additional_only' and jsonb_typeof(p_payload -> 'additional_only') <> 'null' then
    if jsonb_typeof(p_payload -> 'additional_only') <> 'boolean' then
      raise exception 'invalid_additional_only' using errcode = 'PT422';
    end if;
    v_add_only := (p_payload ->> 'additional_only')::boolean;
  end if;

  -- Admin-only options are refused (not silently dropped) for employees.
  if not v_is_admin then
    if v_add_only then
      raise exception 'admin_only_field' using errcode = '42501', detail = 'additional_only';
    end if;
    if exists (select 1 from jsonb_array_elements(
                 case when jsonb_typeof(p_payload -> 'additional_persons') = 'array'
                      then p_payload -> 'additional_persons' else '[]'::jsonb end) e
               where jsonb_typeof(e) = 'object'
                 and (e ? 'period' or e ? 'membership_type' or e ? 'start_date')) then
      raise exception 'admin_only_field' using errcode = '42501', detail = 'additional_persons';
    end if;
  end if;

  v_full_name := public.app_payload_text(p_payload, 'full_name', true);
  v_unit      := public.app_payload_text(p_payload, 'unit_number');
  v_p_name    := public.app_payload_text(p_payload, 'partner_name', true);
  v_ap        := public.app_payload_persons(p_payload -> 'additional_persons', v_is_admin);

  begin
    v_headcount := public.application_headcount(v_p_name, v_ap);
  exception when sqlstate '22023' then
    raise exception 'invalid_additional_persons' using errcode = 'PT422';
  end;

  perform public.app_require_active_periods(v_period, v_ap);

  select u.email into v_email from auth.users u where u.id = v_uid;

  insert into public.applications (
    idempotency_key, period, membership_type, user_type, full_name, unit_number,
    partner_name, additional_persons, persons_count, status, start_date, additional_only,
    created_by, created_by_email_snapshot, last_updated_by, last_updated_by_email_snapshot)
  values (
    p_idempotency_key, v_period, v_membership, v_user_type, v_full_name, v_unit,
    v_p_name, v_ap, v_headcount, 'pending', v_start_raw::date, v_add_only,
    v_uid, v_email, v_uid, v_email)
  returning * into v_row;

  return public.app_application_json(v_row);
end;
$function$;
