-- Conditional voicemails: a campaign holds an ordered list of recordings,
-- each with one condition over the contact's own imported fields. The
-- previous model derived a single object path per campaign
-- (`${campaignId}.mp3`), which left nowhere to hang a second recording.

create table public.campaign_voicemails (
  id             uuid primary key default gen_random_uuid(),
  campaign_id    uuid not null references public.campaigns(id) on delete cascade,
  label          text not null,
  object_path    text not null,
  position       integer not null,
  match_field    text,
  match_operator text,
  match_values   text[],
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint campaign_voicemails_label_not_blank
    check (length(btrim(label)) > 0),

  -- A row is either a complete rule or the catch-all default. Never half a rule.
  constraint campaign_voicemails_rule_complete check (
    (match_field is null and match_operator is null and match_values is null)
    or (match_field is not null and match_operator is not null
        and match_values is not null and cardinality(match_values) > 0)
  ),

  constraint campaign_voicemails_field_allowed check (
    match_field is null
    or match_field in ('member_status', 'preferred_language', 'tags')
  ),

  constraint campaign_voicemails_operator_allowed check (
    match_operator is null or match_operator in ('in', 'not_in')
  ),

  -- Deferrable so the admin reorder can swap two rows' positions inside one
  -- transaction without tripping the constraint mid-statement.
  constraint campaign_voicemails_position_key
    unique (campaign_id, position) deferrable initially deferred
);

-- At most one default per campaign. Zero is legal and means "this campaign
-- has no voicemail configured", which is a new campaign's starting state.
create unique index campaign_voicemails_one_default_idx
  on public.campaign_voicemails (campaign_id)
  where match_field is null;

create trigger campaign_voicemails_set_updated_at
before update on public.campaign_voicemails
for each row execute function public.set_updated_at();

alter table public.campaign_voicemails enable row level security;
revoke all on table public.campaign_voicemails from anon, authenticated;

-- Every existing campaign's current recording becomes its default. Seeding is
-- unconditional: SQL cannot see Storage, so a campaign that never uploaded an
-- MP3 gets a row pointing at an empty path. The settings page reports it
-- as "no MP3 uploaded" and a drop against it refuses -- exactly today's
-- behaviour for that campaign.
--
-- Safe to run again, and worth doing once right after the release goes live:
-- a campaign created between this migration and then has no row yet.
insert into public.campaign_voicemails (campaign_id, label, object_path, position)
select c.id, 'Default', c.id::text || '.mp3', 0
from public.campaigns c
where not exists (select 1 from public.campaign_voicemails v where v.campaign_id = c.id);

-- Reordering is inherently a two-row swap, and both UPDATEs must land in one
-- transaction for the deferred unique constraint to hold. Only conditional
-- rows participate: the default's position carries no meaning for selection
-- and the admin UI always renders it last.
create or replace function public.move_campaign_voicemail(
  p_id uuid,
  p_direction text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_campaign uuid;
  v_position integer;
  v_other_id uuid;
  v_other_position integer;
begin
  select campaign_id into v_campaign
  from public.campaign_voicemails
  where id = p_id and match_field is not null;

  if v_campaign is null then
    raise exception using errcode = 'P0001', message = 'VOICEMAIL_NOT_MOVABLE';
  end if;

  perform pg_advisory_xact_lock(hashtext('campaign-voicemail-order-' || v_campaign::text));

  -- Read position under the lock. campaign_id never changes, so it is safe to read
  -- above; position is volatile and must be read here to ensure we pick the correct
  -- neighbour even if a concurrent transaction swaps positions between our first read
  -- and our lock acquisition.
  select position into v_position
  from public.campaign_voicemails
  where id = p_id;

  if p_direction = 'up' then
    select id, position into v_other_id, v_other_position
    from public.campaign_voicemails
    where campaign_id = v_campaign and match_field is not null and position < v_position
    order by position desc
    limit 1;
  elsif p_direction = 'down' then
    select id, position into v_other_id, v_other_position
    from public.campaign_voicemails
    where campaign_id = v_campaign and match_field is not null and position > v_position
    order by position asc
    limit 1;
  else
    raise exception using errcode = 'P0001', message = 'INVALID_DIRECTION';
  end if;

  -- Already at the end of the list: a no-op, not an error.
  if v_other_id is null then
    return;
  end if;

  update public.campaign_voicemails
  set position = v_other_position, updated_at = now()
  where id = p_id;

  update public.campaign_voicemails
  set position = v_position, updated_at = now()
  where id = v_other_id;
end;
$$;

revoke all on function public.move_campaign_voicemail(uuid, text) from public;
grant execute on function public.move_campaign_voicemail(uuid, text) to service_role;

-- The admin UI builds rules from checkboxes of values that actually exist in
-- the campaign's contacts, which is what removes the
-- typo-that-silently-never-matches failure mode. PostgREST cannot express
-- DISTINCT or unnest, so this is an RPC.
create or replace function public.campaign_contact_field_values(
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
      from public.contacts c
      where c.campaign_id = p_campaign_id and c.member_status is not null
      order by 1;
  elsif p_field = 'preferred_language' then
    return query
      select distinct c.preferred_language
      from public.contacts c
      where c.campaign_id = p_campaign_id and c.preferred_language is not null
      order by 1;
  elsif p_field = 'tags' then
    return query
      select distinct t
      from public.contacts c, unnest(c.tags) as t
      where c.campaign_id = p_campaign_id and t is not null
      order by 1;
  else
    raise exception using errcode = 'P0001', message = 'INVALID_FIELD';
  end if;
end;
$$;

revoke all on function public.campaign_contact_field_values(uuid, text) from public;
grant execute on function public.campaign_contact_field_values(uuid, text) to service_role;
