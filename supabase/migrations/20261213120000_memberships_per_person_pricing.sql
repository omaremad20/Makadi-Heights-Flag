-- =============================================================================
-- Memberships: durations table, per-person duration/type/dates, pricing quote,
-- staff-created applications.
--
-- NON-BREAKING for the current production frontend:
--   * calculate_membership_price() is kept unchanged (the live form uses it).
--   * submit_application() keeps accepting the old payload; start_date is
--     optional at the database level (the new form always sends it).
--   * Durations 6months / 1year are seeded INACTIVE, matching the current
--     frontend (UNAVAILABLE_PERIODS).
--
-- Business rules (confirmed by Omar, 2026-12-13):
--   1 person ............ pack for one, no additional persons.
--   2+ persons .......... applicant + partner are the pack for two: same type,
--                         same period, same dates (the application's).
--   additional person ... period <= pack period, type <= pack type
--                         (clubhouse_and_beach > clubhouse_only),
--                         dates inside the pack's dates; priced at extra_person
--                         for their own type + period.
--   additional_only ..... admin-only flag: every person priced at extra_person,
--                         no pack and no pack rules (the pack lives in the CRM).
--   Per-person period / type / dates and additional_only are admin-only.
--   End date is inclusive: start + duration - 1 day.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Durations (admins show/hide and reorder; lengths are fixed)
-- ---------------------------------------------------------------------------
create table if not exists public.membership_durations (
  code        public.application_period primary key,
  label       text        not null,
  duration    interval    not null,
  sort_order  int         not null,
  is_active   boolean     not null default true,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id) on delete set null,
  updated_by_email_snapshot text,
  constraint membership_durations_label_chk check (char_length(btrim(label)) between 1 and 32),
  constraint membership_durations_duration_chk check (duration > interval '0'),
  constraint membership_durations_sort_order_chk check (sort_order between 0 and 1000)
);

comment on table public.membership_durations is
  'Membership durations offered in forms. Readable by everyone; only active approved admins may change visibility and order.';

insert into public.membership_durations (code, label, duration, sort_order, is_active) values
  ('1year',   '1 Year',   interval '1 year',   10, false),
  ('6months', '6 Months', interval '6 months', 20, false),
  ('3months', '3 Months', interval '3 months', 30, true),
  ('month',   '1 Month',  interval '1 month',  40, true),
  ('10-days', '10 Days',  interval '10 days',  50, true),
  ('week',    'Week',     interval '7 days',   60, true)
on conflict (code) do nothing;

alter table public.membership_durations enable row level security;
revoke all on public.membership_durations from public, anon, authenticated;
grant select on public.membership_durations to anon, authenticated, service_role;
grant update (is_active, sort_order) on public.membership_durations to authenticated;

drop policy if exists membership_durations_read on public.membership_durations;
create policy membership_durations_read on public.membership_durations
  for select to anon, authenticated using (true);

drop policy if exists membership_durations_admin_update on public.membership_durations;
create policy membership_durations_admin_update on public.membership_durations
  for update to authenticated
  using ((select public.is_active_approved_admin()))
  with check ((select public.is_active_approved_admin()));

-- Audit stamping; label/duration/code can never change through the API anyway
-- (no column grant), this keeps them fixed for every role.
create or replace function public.membership_durations_before_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_uid uuid := auth.uid();
begin
  new.code     := old.code;
  new.label    := old.label;
  new.duration := old.duration;
  new.updated_at := now();
  new.updated_by := v_uid;
  if v_uid is not null then
    select u.email into new.updated_by_email_snapshot from auth.users u where u.id = v_uid;
  end if;
  return new;
end;
$$;
revoke all on function public.membership_durations_before_update() from public, anon, authenticated;

drop trigger if exists membership_durations_before_update_trg on public.membership_durations;
create trigger membership_durations_before_update_trg
  before update on public.membership_durations
  for each row execute function public.membership_durations_before_update();

-- ---------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------
-- Length of a duration in days, measured from a fixed date (used to compare durations).
create or replace function public.app_period_days(p_period public.application_period)
returns int
language sql
stable
set search_path = ''
as $$
  select ((date '2026-01-01' + d.duration)::date - date '2026-01-01')
  from public.membership_durations d
  where d.code = p_period
$$;

-- Inclusive end date: a week starting 1 Jan ends 7 Jan.
create or replace function public.app_membership_end_date(p_start date, p_period public.application_period)
returns date
language sql
stable
set search_path = ''
as $$
  select ((p_start + d.duration)::date - 1)
  from public.membership_durations d
  where d.code = p_period
$$;

create or replace function public.app_membership_rank(p_type text)
returns int
language sql
immutable
set search_path = ''
as $$
  select case p_type when 'clubhouse_only' then 1 when 'clubhouse_and_beach' then 2 end
$$;

create or replace function public.app_is_iso_date(t text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select t is not null
     and t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     and pg_input_is_valid(t, 'date')
$$;

revoke all on function public.app_period_days(public.application_period),
  public.app_membership_end_date(date, public.application_period),
  public.app_membership_rank(text),
  public.app_is_iso_date(text)
  from public;
grant execute on function public.app_period_days(public.application_period),
  public.app_membership_end_date(date, public.application_period),
  public.app_membership_rank(text),
  public.app_is_iso_date(text)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. applications: pack start date + admin-only "additional only" pricing
-- ---------------------------------------------------------------------------
alter table public.applications add column if not exists start_date date;
alter table public.applications add column if not exists additional_only boolean not null default false;

-- Person objects may now carry their own period / membership_type / start_date.
-- Missing keys mean "same as the application" (all existing rows).
create or replace function public.app_valid_additional_persons(j jsonb)
returns boolean
language sql
immutable parallel safe
set search_path = ''
as $$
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
                   and (e ->> 'membership_type') in ('clubhouse_only', 'clubhouse_and_beach')))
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
$$;

-- ---------------------------------------------------------------------------
-- 4. Pricing quote (single source of truth for form, calculator and PDF)
--
-- p_additional: JSON array, one object per additional person, each with optional
--   "period" and "membership_type" (missing = same as the application).
-- Returns:
--   { "people": n, "lines": [ { kind, membership_type, period, quantity,
--     unit_price, amount } ... ], "base_price", "vat_rate", "vat_amount",
--     "total_price" }
-- kind: pack_for_one | pack_for_two | additional.
-- Rule violations raise SQLSTATE PT422 with a stable message code.
-- ---------------------------------------------------------------------------
create or replace function public.calculate_membership_quote(
  p_membership_type text,
  p_period          public.application_period,
  p_has_partner     boolean,
  p_additional      jsonb   default null,
  p_additional_only boolean default false,
  p_season_year     int     default 2026)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
  if p_membership_type not in ('clubhouse_only', 'clubhouse_and_beach') then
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
    if v_type not in ('clubhouse_only', 'clubhouse_and_beach') then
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
      if public.app_membership_rank(v_type) > public.app_membership_rank(p_membership_type) then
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
$$;

revoke all on function public.calculate_membership_quote(text, public.application_period, boolean, jsonb, boolean, int) from public;
grant execute on function public.calculate_membership_quote(text, public.application_period, boolean, jsonb, boolean, int)
  to anon, authenticated, service_role;

-- Least-privilege owner, same as calculate_membership_price.
grant select on public.membership_durations to pricing_reader;
drop policy if exists membership_durations_definer_read on public.membership_durations;
create policy membership_durations_definer_read on public.membership_durations
  for select to pricing_reader using (true);
grant execute on function public.app_period_days(public.application_period),
  public.app_membership_rank(text) to pricing_reader;

do $$
begin
  grant pricing_reader to current_user;
  grant create on schema public to pricing_reader;
  alter function public.calculate_membership_quote(text, public.application_period, boolean, jsonb, boolean, int)
    owner to pricing_reader;
  revoke create on schema public from pricing_reader;
exception when others then
  raise exception 'pricing_reader ownership setup failed (SQLSTATE %: %)', sqlstate, sqlerrm using errcode = '42501';
end $$;

-- ---------------------------------------------------------------------------
-- 5. Validation trigger: pack rules + dates, for every insert and every
--    update that touches a membership field.
-- ---------------------------------------------------------------------------
create or replace function public.applications_validate_membership()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_e         jsonb;
  v_start     date;
  v_period    public.application_period;
  v_pack_end  date;
begin
  if new.membership_type is null then
    return new;  -- legacy rows without a type are not priced
  end if;

  -- Raises PT422 on any pack rule violation.
  perform public.calculate_membership_quote(
    new.membership_type, new.period, new.partner_name is not null,
    new.additional_persons, new.additional_only);

  if new.start_date is null then
    if exists (select 1 from jsonb_array_elements(coalesce(new.additional_persons, '[]'::jsonb)) e
               where e ? 'start_date') then
      raise exception 'start_date_required' using errcode = 'PT422';
    end if;
    return new;
  end if;

  if new.additional_only then
    return new;  -- the pack is outside this system; no date rule
  end if;

  v_pack_end := public.app_membership_end_date(new.start_date, new.period);
  for v_e in select value from jsonb_array_elements(coalesce(new.additional_persons, '[]'::jsonb)) loop
    v_start  := coalesce((v_e ->> 'start_date')::date, new.start_date);
    v_period := coalesce(v_e ->> 'period', new.period::text)::public.application_period;
    if v_start < new.start_date or public.app_membership_end_date(v_start, v_period) > v_pack_end then
      raise exception 'additional_dates_outside_pack' using errcode = 'PT422';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.applications_validate_membership() from public, anon, authenticated;

drop trigger if exists applications_validate_membership_trg on public.applications;
create trigger applications_validate_membership_trg
  before insert or update of period, membership_type, partner_name, additional_persons, start_date, additional_only
  on public.applications
  for each row execute function public.applications_validate_membership();

-- ---------------------------------------------------------------------------
-- 6. Re-review + revision log cover the new fields
-- ---------------------------------------------------------------------------
create or replace function public.app_person_memberships(j jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e ->> 'id', 'period', e ->> 'period',
           'membership_type', e ->> 'membership_type', 'start_date', e ->> 'start_date')
           order by e ->> 'id'), '[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(j) = 'array' then j else '[]'::jsonb end) as t(e)
$$;
revoke all on function public.app_person_memberships(jsonb) from public, anon, authenticated;

create or replace function public.app_requires_rereview(o public.applications, n public.applications)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select o.period is distinct from n.period
      or o.membership_type is distinct from n.membership_type
      or o.user_type is distinct from n.user_type
      or o.unit_number is distinct from n.unit_number
      or o.persons_count is distinct from n.persons_count
      or o.start_date is distinct from n.start_date
      or o.additional_only is distinct from n.additional_only
      or (o.partner_name is null) <> (n.partner_name is null)
      or public.app_person_ids(o.additional_persons) is distinct from public.app_person_ids(n.additional_persons)
      or public.app_person_memberships(o.additional_persons) is distinct from public.app_person_memberships(n.additional_persons)
$$;
revoke all on function public.app_requires_rereview(public.applications, public.applications) from public, anon, authenticated;

create or replace function public.applications_log_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cols constant text[] := array[
    'period','membership_type','user_type','full_name','unit_number','mobile','email',
    'nationality','partner_name','partner_nationality','partner_mobile','partner_email',
    'additional_persons','persons_count','status','start_date','additional_only'];
  v_old    jsonb := to_jsonb(old);
  v_new    jsonb := to_jsonb(new);
  v_fields text[];
  v_before jsonb;
  v_after  jsonb;
  v_uid    uuid := auth.uid();
  v_email  text;
begin
  select array_agg(k order by k),
         jsonb_object_agg(k, v_old -> k),
         jsonb_object_agg(k, v_new -> k)
    into v_fields, v_before, v_after
    from unnest(v_cols) as k
   where (v_old -> k) is distinct from (v_new -> k);

  if v_fields is null then
    return null;
  end if;

  if v_uid is not null then
    select u.email into v_email from auth.users u where u.id = v_uid;
  end if;

  insert into public.application_revisions (
    application_id, changed_by, changed_by_email_snapshot,
    changed_fields, old_values, new_values, status_reset_for_review)
  values (
    new.id, v_uid, v_email, v_fields, v_before, v_after,
    old.status = 'approved' and new.status = 'pending' and public.app_requires_rereview(old, new));

  return null;
end;
$$;
revoke all on function public.applications_log_revision() from public, anon, authenticated;

grant update (start_date, additional_only) on public.applications to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Shared payload parsing for submit_application / staff_create_application
-- ---------------------------------------------------------------------------
-- Normalizes the additional persons of a payload. With p_allow_membership the
-- per-person period / membership_type / start_date keys are kept (admins);
-- otherwise they are dropped, so the person follows the application.
create or replace function public.app_payload_persons(p_ap jsonb, p_allow_membership boolean)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare v jsonb;
begin
  if p_ap is null or jsonb_typeof(p_ap) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_ap) <> 'array' then
    raise exception 'invalid_additional_persons' using errcode = 'PT422';
  end if;
  if jsonb_array_length(p_ap) = 0 then
    return null;
  end if;
  select jsonb_agg(
           public.app_normalize_person(
             case when jsonb_typeof(e) = 'object' then
               (e - 'id' - 'relative' - 'mobile')
               - case when p_allow_membership then '{}'::text[]
                      else array['period', 'membership_type', 'start_date'] end
             else e end)
           order by ord)
    into v
    from jsonb_array_elements(p_ap) with ordinality as t(e, ord);
  return v;
end;
$$;
revoke all on function public.app_payload_persons(jsonb, boolean) from public, anon, authenticated;

create or replace function public.app_require_active_periods(p_period public.application_period, p_ap jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (select 1 from public.membership_durations d where d.code = p_period and d.is_active) then
    raise exception 'period_unavailable' using errcode = 'PT422';
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_ap, '[]'::jsonb)) e
     where e ? 'period'
       and not exists (select 1 from public.membership_durations d
                        where d.code::text = e ->> 'period' and d.is_active)) then
    raise exception 'period_unavailable' using errcode = 'PT422';
  end if;
end;
$$;
revoke all on function public.app_require_active_periods(public.application_period, jsonb) from public, anon, authenticated;

create or replace function public.app_application_json(r public.applications)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id,
    'created_at', r.created_at,
    'period', r.period,
    'membership_type', r.membership_type,
    'user_type', r.user_type,
    'full_name', r.full_name,
    'unit_number', r.unit_number,
    'mobile', r.mobile,
    'email', r.email,
    'nationality', r.nationality,
    'partner_name', r.partner_name,
    'partner_nationality', r.partner_nationality,
    'partner_mobile', r.partner_mobile,
    'partner_email', r.partner_email,
    'additional_persons', r.additional_persons,
    'persons_count', r.persons_count,
    'start_date', r.start_date,
    'end_date', case when r.start_date is not null then public.app_membership_end_date(r.start_date, r.period) end,
    'additional_only', r.additional_only,
    'status', r.status)
$$;
revoke all on function public.app_application_json(public.applications) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Public submission: + start_date, inactive durations refused,
--    per-person membership keys dropped. Old payloads keep working.
-- ---------------------------------------------------------------------------
create or replace function public.submit_application(
  p_idempotency_key uuid,
  p_payload jsonb,
  p_ip_hash text,
  p_max_requests integer default 10,
  p_window_seconds integer default 3600)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
  if v_membership not in ('clubhouse_only', 'clubhouse_and_beach') then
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
$$;

revoke all on function public.submit_application(uuid, jsonb, text, integer, integer) from public, anon, authenticated;
grant execute on function public.submit_application(uuid, jsonb, text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 9. Staff-created applications (employees and admins, from the dashboard)
--    Employees: same options as the public form.
--    Admins:    + additional_only, per-person period / type / start_date.
-- ---------------------------------------------------------------------------
create or replace function public.staff_create_application(
  p_idempotency_key uuid,
  p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
  if v_membership is null or v_membership not in ('clubhouse_only', 'clubhouse_and_beach') then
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
$$;

revoke all on function public.staff_create_application(uuid, jsonb) from public, anon;
grant execute on function public.staff_create_application(uuid, jsonb) to authenticated;
