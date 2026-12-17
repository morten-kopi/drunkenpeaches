-- =============================================================================
-- Admins, and a deadline for the lunch questionnaire
--
-- 1. Admins. Until now every committee member could change everything. From
--    now on only admins create and edit lunches, add and remove attendees,
--    and change the member list, venues, guests, settings and emails. The
--    rest of the committee keeps seeing everything it saw, including the
--    questionnaire answers.
--    - Admin is a flag on the membership (is_admin), separate from the role:
--      an admin need not be on the committee. The committee's early sign-up
--      window still follows the role.
--    - is_admin_of(club): an active admin of the club.
--    - is_committee_of(club) now counts admins too, so an admin sees every
--      committee page. It stays the check for the committee's reads.
--    - Every write policy and committee function checks is_admin_of instead.
--      The tables of removed features (tastings, wines, lunch_wines,
--      lunch_roles) are left as they are.
--    - The President, Vice president, Secretary and Food Master become
--      admins. A club left without an active admin makes its active
--      committee admins, so no club is locked out.
-- 2. The questionnaire closes a number of days after the lunch, a club
--    setting (questionnaire_close_days, 5 by default). Members can answer
--    until the end of that day on the club's clock; after that the answers
--    are final and submit_questionnaire refuses new ones. Changing the
--    setting moves the deadline of every lunch.
-- 3. questionnaire_reminder_sent_at marks the reminder sent the day before
--    the questionnaire closes, so it goes once.
-- =============================================================================

-- ---------- admins -------------------------------------------------------------

alter table memberships add column is_admin boolean not null default false;

comment on column memberships.is_admin is
  'Runs the club in the app: lunches, attendees, members, venues, settings. Separate from role; the committee without it only reads.';

create or replace function public.is_admin_of(p_club uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from memberships m
    where m.club_id = p_club and m.user_id = auth.uid()
      and m.status = 'active' and m.is_admin
  );
$$;

-- Admins see every committee page, also when they are not on the committee.
create or replace function public.is_committee_of(p_club uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from memberships m
    where m.club_id = p_club and m.user_id = auth.uid()
      and m.status = 'active' and (m.role = 'committee' or m.is_admin)
  );
$$;

update memberships set is_admin = true
  where status in ('active', 'invited')
    and lower(btrim(function)) in
      ('president', 'vice president', 'vice-president', 'secretary', 'food master', 'foodmaster');

update memberships m set is_admin = true
  where m.role = 'committee' and m.status = 'active'
    and not exists (
      select 1 from memberships a
      where a.club_id = m.club_id and a.status = 'active' and a.is_admin
    );

-- ---------- writes: admins only --------------------------------------------------

drop policy clubs_update on clubs;
create policy clubs_update on clubs for update using (is_admin_of(id));

drop policy memberships_insert on memberships;
drop policy memberships_update on memberships;
create policy memberships_insert on memberships for insert with check (is_admin_of(club_id));
create policy memberships_update on memberships for update using (is_admin_of(club_id));

drop policy venues_write on venues;
drop policy venues_update on venues;
drop policy venues_delete on venues;
create policy venues_write on venues for insert with check (is_admin_of(club_id));
create policy venues_update on venues for update using (is_admin_of(club_id));
create policy venues_delete on venues for delete using (is_admin_of(club_id));

drop policy lunches_insert on lunches;
drop policy lunches_update on lunches;
drop policy lunches_delete on lunches;
create policy lunches_insert on lunches for insert with check (is_admin_of(club_id));
create policy lunches_update on lunches for update using (is_admin_of(club_id));
create policy lunches_delete on lunches for delete
  using (is_admin_of(club_id) and status = 'draft');

drop policy guests_update on guests;
create policy guests_update on guests for update
  using (is_admin_of(club_id)) with check (is_admin_of(club_id));

drop policy email_templates_insert on email_templates;
drop policy email_templates_update on email_templates;
drop policy email_templates_delete on email_templates;
create policy email_templates_insert on email_templates for insert
  with check (is_admin_of(club_id));
create policy email_templates_update on email_templates for update
  using (is_admin_of(club_id)) with check (is_admin_of(club_id));
create policy email_templates_delete on email_templates for delete
  using (is_admin_of(club_id));

-- The committee functions, as they are live, with is_admin_of for
-- is_committee_of. create or replace keeps their grants.
create or replace function public.committee_remove_signup(p_signup uuid)
 RETURNS TABLE(membership_id uuid, email text, full_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_signup signups%rowtype;
begin
  select * into v_signup from signups where id = p_signup;
  if v_signup is null then raise exception 'Signup not found'; end if;
  if not is_admin_of(v_signup.club_id) then raise exception 'Admins only'; end if;

  update signups set status = 'cancelled', cancelled_at = now() where id = p_signup;
  return query select * from promote_from_waitlist(v_signup.lunch_id);
end;
$function$;

create or replace function public.set_lunch_capacity(p_lunch uuid, p_capacity integer)
 RETURNS TABLE(membership_id uuid, email text, full_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lunch lunches%rowtype;
begin
  if p_capacity < 0 then raise exception 'Capacity must be >= 0'; end if;
  select * into v_lunch from lunches where id = p_lunch for update;
  if v_lunch is null then raise exception 'Lunch not found'; end if;
  if not is_admin_of(v_lunch.club_id) then raise exception 'Admins only'; end if;

  update lunches set capacity = p_capacity where id = p_lunch;
  return query select * from promote_from_waitlist(p_lunch);
end;
$function$;

create or replace function public.cancel_lunch(p_lunch uuid)
 RETURNS TABLE(membership_id uuid, email text, full_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lunch lunches%rowtype;
begin
  select * into v_lunch from lunches where id = p_lunch for update;
  if v_lunch is null then raise exception 'Lunch not found'; end if;
  if not is_admin_of(v_lunch.club_id) then raise exception 'Admins only'; end if;

  return query
    select s.membership_id, m.email, m.full_name
    from signups s join memberships m on m.id = s.membership_id
    where s.lunch_id = p_lunch and s.status in ('confirmed', 'waitlisted');

  update signups set status = 'cancelled', cancelled_at = now()
    where lunch_id = p_lunch and status in ('confirmed', 'waitlisted');
  update lunches set status = 'cancelled' where id = p_lunch;
end;
$function$;

create or replace function public.mark_attendance(p_signup uuid, p_attended boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_club uuid;
begin
  select club_id into v_club from signups where id = p_signup;
  if v_club is null then raise exception 'Signup not found'; end if;
  if not is_admin_of(v_club) then raise exception 'Admins only'; end if;
  update signups set attended = p_attended where id = p_signup;
end;
$function$;

create or replace function public.set_club_timezone(p_club uuid, p_timezone text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_old text;
begin
  if not is_admin_of(p_club) then raise exception 'Admins only'; end if;
  if not exists (select 1 from pg_timezone_names where name = p_timezone) then
    raise exception 'Unknown time zone: %', p_timezone;
  end if;

  select timezone into v_old from clubs where id = p_club for update;
  if v_old is null then raise exception 'Club not found'; end if;
  if v_old = p_timezone then return; end if;

  update lunches set
    signup_opens_at = (signup_opens_at at time zone v_old) at time zone p_timezone,
    members_open_at = (members_open_at at time zone v_old) at time zone p_timezone,
    guests_open_at = (guests_open_at at time zone v_old) at time zone p_timezone,
    signup_cutoff_at = (signup_cutoff_at at time zone v_old) at time zone p_timezone
  where club_id = p_club and status in ('draft', 'released');

  update clubs set timezone = p_timezone where id = p_club;
end;
$function$;

create or replace function public.committee_set_guests(p_signup uuid, p_guests jsonb, p_force boolean DEFAULT false)
 RETURNS TABLE(membership_id uuid, email text, full_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lunch_id uuid;
  v_lunch lunches%rowtype;
  v_signup signups%rowtype;
  v_ids uuid[];
  v_guest_count int;
begin
  select s.lunch_id into v_lunch_id from signups s where s.id = p_signup;
  if v_lunch_id is null then raise exception 'Signup not found'; end if;
  select * into v_lunch from lunches where id = v_lunch_id for update;
  if not is_admin_of(v_lunch.club_id) then raise exception 'Admins only'; end if;
  if v_lunch.status = 'cancelled' then raise exception 'This lunch is cancelled'; end if;

  select * into v_signup from signups where id = p_signup;
  if v_signup.status = 'cancelled' then raise exception 'That place was withdrawn'; end if;

  v_ids := resolve_guests(v_lunch.club_id, v_lunch.id, v_signup.membership_id, p_guests, true);
  v_guest_count := coalesce(array_length(v_ids, 1), 0);

  if v_guest_count > v_signup.guest_count
     and v_signup.status = 'confirmed'
     and v_lunch.status in ('draft', 'released')
     and not p_force
     and lunch_seats_taken(v_lunch.id) - v_signup.guest_count + v_guest_count > v_lunch.capacity then
    raise exception 'Not enough seats for that many guests. Tick "Seat even if full" to add them anyway.';
  end if;

  perform set_signup_guests(p_signup, v_ids);
  return query select * from promote_from_waitlist(v_lunch.id);
end;
$function$;

create or replace function public.committee_add_signup_with_guests(p_lunch uuid, p_membership uuid, p_guests jsonb DEFAULT '[]'::jsonb, p_force boolean DEFAULT false)
 RETURNS signups
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lunch lunches%rowtype;
  v_existing signups%rowtype;
  v_ids uuid[];
  v_guest_count int;
  v_status signup_status;
  v_result signups%rowtype;
  v_host text;
begin
  select * into v_lunch from lunches where id = p_lunch for update;
  if v_lunch is null then raise exception 'Lunch not found'; end if;
  if not is_admin_of(v_lunch.club_id) then raise exception 'Admins only'; end if;
  if v_lunch.status not in ('draft', 'released') then
    raise exception 'This lunch is no longer open';
  end if;
  if not exists (
    select 1 from memberships
    where id = p_membership and club_id = v_lunch.club_id and status = 'active'
  ) then
    raise exception 'Member not found';
  end if;

  select * into v_existing from signups
    where lunch_id = p_lunch and membership_id = p_membership;
  if v_existing.id is not null and v_existing.status <> 'cancelled' then
    raise exception 'That member is already signed up';
  end if;
  v_host := guest_seat_holder(p_lunch, p_membership);
  if v_host is not null then
    raise exception 'That member is already coming to this lunch as a guest of %. Take them off %''s guests first.', v_host, v_host;
  end if;

  v_ids := resolve_guests(v_lunch.club_id, p_lunch, p_membership, p_guests, true);
  v_guest_count := coalesce(array_length(v_ids, 1), 0);

  if p_force or lunch_seats_taken(p_lunch) + 1 + v_guest_count <= v_lunch.capacity then
    v_status := 'confirmed';
  else
    v_status := 'waitlisted';
  end if;

  if v_existing.id is not null then
    update signups
      set status = v_status, guest_count = v_guest_count,
          created_at = now(), cancelled_at = null, added_by_committee = true
      where id = v_existing.id returning * into v_result;
  else
    insert into signups (club_id, lunch_id, membership_id, status, guest_count, added_by_committee)
      values (v_lunch.club_id, p_lunch, p_membership, v_status, v_guest_count, true)
      returning * into v_result;
  end if;

  perform set_signup_guests(v_result.id, v_ids);
  return v_result;
end;
$function$;

-- ---------- the questionnaire closes -----------------------------------------------

alter table clubs
  add column questionnaire_close_days int not null default 5
    check (questionnaire_close_days between 1 and 60);

comment on column clubs.questionnaire_close_days is
  'Days after the lunch date that members can answer the questionnaire, until the end of that day on the club''s clock.';

alter table lunches add column questionnaire_reminder_sent_at timestamptz;

comment on column lunches.questionnaire_reminder_sent_at is
  'When the reminder went out the day before the questionnaire closes, to members who had not answered. Set before sending, so it goes once.';

-- The moment answers stop: midnight after the last day, on the club's clock.
-- lib/questionnaire.ts has the same rule as questionnaireClosesAt.
create or replace function public.questionnaire_closes_at(
  p_lunch_date date, p_close_days int, p_timezone text
) returns timestamptz language sql stable as $$
  select (p_lunch_date + p_close_days + 1)::timestamp at time zone p_timezone;
$$;

-- 00014's version, as it is live, with the deadline after the opening check.
create or replace function public.submit_questionnaire(p_lunch uuid, p_answers jsonb)
 RETURNS questionnaire_responses
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lunch lunches%rowtype;
  v_timezone text;
  v_close_days int;
  v_membership memberships%rowtype;
  v_form questionnaires%rowtype;
  v_question jsonb;
  v_given text;
  v_option jsonb;
  v_answers jsonb := '{}'::jsonb;
  v_result questionnaire_responses%rowtype;
begin
  select * into v_lunch from lunches where id = p_lunch for update;
  if v_lunch.id is null then raise exception 'Lunch not found'; end if;
  if not v_lunch.questionnaire_enabled
     or v_lunch.status not in ('released', 'completed') then
    raise exception 'There is no questionnaire for this lunch';
  end if;

  select timezone, questionnaire_close_days into v_timezone, v_close_days
    from clubs where id = v_lunch.club_id;
  if now() < (v_lunch.lunch_date + v_lunch.start_time) at time zone v_timezone then
    raise exception 'The questionnaire opens when the lunch starts';
  end if;
  if now() >= questionnaire_closes_at(v_lunch.lunch_date, v_close_days, v_timezone) then
    raise exception 'The questionnaire closed on %, so the answers are final',
      to_char(v_lunch.lunch_date + v_close_days, 'FMDy FMDD FMMon YYYY');
  end if;

  select * into v_membership from memberships
    where club_id = v_lunch.club_id and user_id = auth.uid() and status = 'active';
  if v_membership.id is null then
    raise exception 'You are not an active member of this club';
  end if;

  if not exists (
    select 1 from signups
    where lunch_id = p_lunch and membership_id = v_membership.id
      and status = 'confirmed' and attended is distinct from false
  ) then
    raise exception 'The questionnaire is for members who were at the lunch';
  end if;

  if v_lunch.questionnaire_id is not null then
    select * into v_form from questionnaires where id = v_lunch.questionnaire_id;
  else
    select * into v_form from questionnaires
      where club_id = v_lunch.club_id
      order by created_at desc, id
      limit 1;
    if v_form.id is null then
      raise exception 'No questionnaire is set up for this club';
    end if;
    update lunches set questionnaire_id = v_form.id where id = p_lunch;
  end if;

  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then
    p_answers := '{}'::jsonb;
  end if;

  for v_question in select value from jsonb_array_elements(v_form.questions) loop
    v_given := btrim(coalesce(p_answers ->> (v_question->>'key'), ''));

    if v_given = '' then
      if coalesce((v_question->>'required')::boolean, false) then
        raise exception 'Please answer "%"', v_question->>'label';
      end if;
      continue;
    end if;

    if v_question->>'type' = 'rating' then
      select o.value into v_option
        from jsonb_array_elements(v_question->'options') o
        where (o.value->>'value')::numeric = case
          when v_given ~ '^-?[0-9]+(\.[0-9]+)?$' then v_given::numeric end
        limit 1;
      if v_option is null then
        raise exception 'Pick one of the answers to "%"', v_question->>'label';
      end if;
      v_answers := v_answers || jsonb_build_object(v_question->>'key', v_option->'value');
      v_option := null;
    elsif v_question->>'type' = 'choice' then
      select o.value into v_option
        from jsonb_array_elements(v_question->'options') o
        where o.value->>'value' = v_given
        limit 1;
      if v_option is null then
        raise exception 'Pick one of the answers to "%"', v_question->>'label';
      end if;
      v_answers := v_answers || jsonb_build_object(v_question->>'key', v_option->'value');
      v_option := null;
    else
      if length(v_given) > 5000 then
        raise exception 'Keep "%" under 5000 characters', v_question->>'label';
      end if;
      v_answers := v_answers || jsonb_build_object(v_question->>'key', v_given);
    end if;
  end loop;

  insert into questionnaire_responses (club_id, lunch_id, membership_id, questionnaire_id, answers)
    values (v_lunch.club_id, p_lunch, v_membership.id, v_form.id, v_answers)
  on conflict (lunch_id, membership_id) do update
    set answers = excluded.answers,
        questionnaire_id = excluded.questionnaire_id,
        updated_at = now()
  returning * into v_result;

  return v_result;
end;
$function$;
