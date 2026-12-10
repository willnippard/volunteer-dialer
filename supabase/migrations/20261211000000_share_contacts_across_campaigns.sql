do $$
begin
  if exists (
    select 1
    from public.contacts c
    join public.campaigns ca on ca.id = c.campaign_id
    where ca.org_id is null
  ) then
    raise exception 'Some campaigns with contacts have no organization. Run npm run backfill-organizations first.';
  end if;
end;
$$;

alter table public.contacts add column org_id uuid references public.organizations(id);
alter table public.contacts alter column campaign_id drop not null;
alter table public.contacts add constraint contacts_org_qomon_id_key unique (org_id, qomon_id);
alter table public.contacts add constraint contacts_id_org_key unique (id, org_id);
alter table public.campaigns add constraint campaigns_id_org_key unique (id, org_id);

create table public.campaign_contacts (
  org_id uuid not null references public.organizations(id),
  campaign_id uuid not null,
  contact_id uuid not null,
  contacted boolean not null default false,
  contacted_at timestamptz,
  claimed_by text,
  claimed_by_volunteer_id uuid references public.volunteers(id),
  claimed_at timestamptz,
  added_at timestamptz not null default now(),
  primary key (campaign_id, contact_id),
  constraint campaign_contacts_campaign_fkey
    foreign key (campaign_id, org_id) references public.campaigns (id, org_id) on delete cascade,
  constraint campaign_contacts_contact_fkey
    foreign key (contact_id, org_id) references public.contacts (id, org_id)
);

create index campaign_contacts_contact_idx on public.campaign_contacts (contact_id);
create index campaign_contacts_available_idx on public.campaign_contacts (campaign_id) where contacted = false;

alter table public.campaign_contacts enable row level security;
revoke all on table public.campaign_contacts from anon, authenticated;

create temporary table contact_copies on commit drop as
select c.id,
       ca.org_id,
       first_value(c.id) over (
         partition by ca.org_id, c.qomon_id
         order by ca.repeat_contacts, c.created_at desc, c.id desc
       ) as kept_id
from public.contacts c
join public.campaigns ca on ca.id = c.campaign_id;

update public.contacts c
set org_id = copies.org_id
from contact_copies copies
where copies.id = c.id and copies.kept_id = c.id;

insert into public.campaign_contacts (
  org_id, campaign_id, contact_id, contacted, contacted_at,
  claimed_by, claimed_by_volunteer_id, claimed_at, added_at
)
select copies.org_id, c.campaign_id, copies.kept_id, c.contacted, c.contacted_at,
       c.claimed_by, c.claimed_by_volunteer_id, c.claimed_at, c.created_at
from public.contacts c
join contact_copies copies on copies.id = c.id;

update public.call_audit a
set contact_id = copies.kept_id
from contact_copies copies
where copies.id = a.contact_id and copies.kept_id <> copies.id;

update public.contact_interactions i
set contact_id = copies.kept_id
from contact_copies copies
where copies.id = i.contact_id and copies.kept_id <> copies.id;

create or replace function public.set_contact_interaction_campaign_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.campaign_id is null then
    select campaign_id into new.campaign_id from public.contacts where id = new.contact_id;
  end if;
  select org_id into new.org_id from public.campaigns where id = new.campaign_id;
  return new;
end;
$$;

create or replace function public.claim_next_campaign_contact(
  p_org_id uuid,
  p_campaign_id uuid,
  p_volunteer_id uuid,
  p_volunteer_name text
)
returns public.contacts
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.contacts;
  v_contact_id uuid;
  v_campaign_org_id uuid;
  v_prioritize_donors boolean;
  v_deprioritize_members boolean;
  v_repeat_contacts boolean;
begin
  select org_id,
         coalesce(prioritize_donors, false),
         coalesce(deprioritize_members, false),
         coalesce(repeat_contacts, false)
    into v_campaign_org_id, v_prioritize_donors, v_deprioritize_members, v_repeat_contacts
  from public.campaigns
  where id = p_campaign_id;

  if v_campaign_org_id is distinct from p_org_id then
    raise exception using errcode = 'P0001', message = 'CAMPAIGN_ORG_MISMATCH';
  end if;

  if not exists (select 1 from public.volunteers where id = p_volunteer_id and org_id = p_org_id) then
    raise exception using errcode = 'P0001', message = 'VOLUNTEER_ORG_MISMATCH';
  end if;

  if v_repeat_contacts then
    update public.campaign_contacts
    set contacted = false,
        contacted_at = null,
        claimed_by = btrim(p_volunteer_name),
        claimed_by_volunteer_id = p_volunteer_id,
        claimed_at = now()
    where campaign_id = p_campaign_id
      and contact_id = (
        select contact_id from public.campaign_contacts
        where campaign_id = p_campaign_id
        order by random()
        limit 1
        for update skip locked
      )
    returning contact_id into v_contact_id;
  else
    update public.campaign_contacts
    set contacted = true,
        contacted_at = now(),
        claimed_by = btrim(p_volunteer_name),
        claimed_by_volunteer_id = p_volunteer_id,
        claimed_at = now()
    where campaign_id = p_campaign_id
      and contact_id = (
        select cc.contact_id
        from public.campaign_contacts cc
        join public.contacts c on c.id = cc.contact_id
        where cc.campaign_id = p_campaign_id
          and cc.contacted = false
        order by (v_prioritize_donors and (c.tags && array['Donor - Medium', 'Donor - Small']::text[])) desc,
                 (v_deprioritize_members
                   and coalesce(c.member_status like 'Current%' or c.member_status like 'New%', false)) asc,
                 random()
        limit 1
        for update of cc skip locked
      )
    returning contact_id into v_contact_id;
  end if;

  select * into claimed from public.contacts where id = v_contact_id;
  return claimed;
end;
$$;

revoke all on function public.claim_next_campaign_contact(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_next_campaign_contact(uuid, uuid, uuid, text) to service_role;

create or replace function public.reserve_campaign_call(
  p_org_id uuid,
  p_user_id uuid,
  p_volunteer_id uuid,
  p_volunteer_name text,
  p_contact_id uuid,
  p_campaign_id uuid,
  p_idempotency_key uuid,
  p_global_call_limit integer default 30
)
returns public.call_audit
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.call_audit;
  active_count integer;
  created public.call_audit;
  new_id uuid := gen_random_uuid();
  v_destination_e164 text;
begin
  if not exists (select 1 from public.campaigns where id = p_campaign_id and org_id = p_org_id) then
    raise exception using errcode = 'P0001', message = 'CAMPAIGN_ORG_MISMATCH';
  end if;

  if not exists (select 1 from public.volunteers where id = p_volunteer_id and org_id = p_org_id) then
    raise exception using errcode = 'P0001', message = 'VOLUNTEER_ORG_MISMATCH';
  end if;

  perform pg_advisory_xact_lock(hashtext('volunteer-dialer-active-calls'));

  update public.call_audit
  set status = 'failed',
      ended_at = coalesce(ended_at, now()),
      failure_code = coalesce(failure_code, 'STALE_SESSION'),
      updated_at = now()
  where status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled')
    and created_at < now() - interval '2 hours';

  select * into existing
  from public.call_audit
  where user_id = p_user_id and idempotency_key = p_idempotency_key;

  if found then
    return existing;
  end if;

  if exists (
    select 1 from public.call_audit
    where user_id = p_user_id
      and status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled')
  ) then
    raise exception using errcode = 'P0001', message = 'USER_ALREADY_ACTIVE';
  end if;

  select count(*) into active_count
  from public.call_audit
  where status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled');

  if p_global_call_limit < 1 then
    raise exception using errcode = 'P0001', message = 'INVALID_GLOBAL_CALL_LIMIT';
  end if;

  if active_count >= p_global_call_limit then
    raise exception using errcode = 'P0001', message = 'GLOBAL_CALL_LIMIT';
  end if;

  select c.phone_e164 into v_destination_e164
  from public.contacts c
  join public.campaign_contacts cc on cc.contact_id = c.id
  where c.id = p_contact_id
    and cc.campaign_id = p_campaign_id;

  if v_destination_e164 is null then
    raise exception using errcode = 'P0001', message = 'CONTACT_NOT_FOUND';
  end if;

  insert into public.call_audit (
    id,
    user_id,
    volunteer_id,
    volunteer_name,
    contact_id,
    campaign_id,
    destination_e164,
    conference_name,
    idempotency_key
  ) values (
    new_id,
    p_user_id,
    p_volunteer_id,
    btrim(p_volunteer_name),
    p_contact_id,
    p_campaign_id,
    v_destination_e164,
    'call_' || replace(new_id::text, '-', ''),
    p_idempotency_key
  ) returning * into created;

  return created;
end;
$$;

revoke all on function public.reserve_campaign_call(uuid, uuid, uuid, text, uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.reserve_campaign_call(uuid, uuid, uuid, text, uuid, uuid, uuid, integer) to service_role;

create or replace function public.campaign_list_stats(p_campaign_id uuid)
returns table (total bigint, called bigint, claimed bigint)
language sql
stable
security definer
set search_path = public
as $$
  select
    (select count(*) from public.campaign_contacts
      where campaign_id = p_campaign_id) as total,
    (select count(distinct contact_id) from public.contact_interactions
      where campaign_id = p_campaign_id) as called,
    (select count(*) from public.campaign_contacts
      where campaign_id = p_campaign_id and contacted) as claimed;
$$;

revoke all on function public.campaign_list_stats(uuid) from public, anon, authenticated;
grant execute on function public.campaign_list_stats(uuid) to service_role;

create or replace function public.campaign_list_field_values(
  p_campaign_id uuid,
  p_field text
)
returns setof text
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_field = 'member_status' then
    return query
      select distinct c.member_status
      from public.campaign_contacts cc
      join public.contacts c on c.id = cc.contact_id
      where cc.campaign_id = p_campaign_id and c.member_status is not null
      order by 1;
  elsif p_field = 'preferred_language' then
    return query
      select distinct c.preferred_language
      from public.campaign_contacts cc
      join public.contacts c on c.id = cc.contact_id
      where cc.campaign_id = p_campaign_id and c.preferred_language is not null
      order by 1;
  elsif p_field = 'tags' then
    return query
      select distinct t
      from public.campaign_contacts cc
      join public.contacts c on c.id = cc.contact_id
      cross join unnest(c.tags) as t
      where cc.campaign_id = p_campaign_id and t is not null
      order by 1;
  else
    raise exception using errcode = 'P0001', message = 'INVALID_FIELD';
  end if;
end;
$$;

revoke all on function public.campaign_list_field_values(uuid, text) from public, anon, authenticated;
grant execute on function public.campaign_list_field_values(uuid, text) to service_role;

create or replace function public.merge_volunteers(
  p_org_id uuid,
  p_source_id uuid,
  p_target_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_source_id = p_target_id then
    raise exception using errcode = 'P0001', message = 'MERGE_SAME_VOLUNTEER';
  end if;

  if not exists (
    select 1 from public.volunteers
    where id = p_target_id and org_id = p_org_id and merged_into_id is null
  ) then
    raise exception using errcode = 'P0001', message = 'MERGE_TARGET_INVALID';
  end if;

  if not exists (
    select 1 from public.volunteers
    where id = p_source_id and org_id = p_org_id and merged_into_id is null
  ) then
    raise exception using errcode = 'P0001', message = 'MERGE_SOURCE_INVALID';
  end if;

  update public.volunteers set merged_into_id = p_target_id where merged_into_id = p_source_id;
  update public.volunteers set merged_into_id = p_target_id where id = p_source_id;

  update public.call_audit set volunteer_id = p_target_id where volunteer_id = p_source_id;
  update public.contact_interactions set volunteer_id = p_target_id where volunteer_id = p_source_id;
  update public.contacts set claimed_by_volunteer_id = p_target_id where claimed_by_volunteer_id = p_source_id;
  update public.campaign_contacts set claimed_by_volunteer_id = p_target_id where claimed_by_volunteer_id = p_source_id;

  insert into public.campaign_volunteers (campaign_id, volunteer_id, added_at, added_by_staff_id)
  select campaign_id, p_target_id, added_at, added_by_staff_id
  from public.campaign_volunteers
  where volunteer_id = p_source_id
  on conflict (campaign_id, volunteer_id) do nothing;

  delete from public.campaign_volunteers where volunteer_id = p_source_id;

  update public.volunteers
  set last_seen_at = greatest(
    last_seen_at,
    (select last_seen_at from public.volunteers where id = p_source_id)
  )
  where id = p_target_id;
end;
$$;

notify pgrst, 'reload schema';
