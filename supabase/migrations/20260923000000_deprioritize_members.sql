-- Campaigns aimed at renewals and conversions want to reach people who are NOT
-- currently members first. This is a second, independent ordering setting: a
-- campaign can prioritise donors, deprioritise members, both, or neither.
--
-- "Member" here means Current (Voting or Non-Voting) or New (Non-Voting) --
-- someone with nothing to renew. Expired, Lapsed and a blank status are the
-- ones worth calling, so they sort first.
--
-- Precedence: donor prioritisation was the first of these settings added, so it
-- is the primary sort and membership breaks ties within a donor band. Swapping
-- the two `order by` lines below is all a future reordering needs.

alter table public.campaigns
  add column if not exists deprioritize_members boolean not null default false;

comment on column public.campaigns.deprioritize_members is
  'When true, claim_next_contact serves non-members (Expired, Lapsed, or no status) before Current and New members in this campaign.';

create or replace function public.claim_next_contact(
  p_campaign_id uuid,
  p_volunteer_name text
)
returns public.contacts
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.contacts;
  v_prioritize_donors boolean;
  v_deprioritize_members boolean;
begin
  select coalesce(prioritize_donors, false), coalesce(deprioritize_members, false)
    into v_prioritize_donors, v_deprioritize_members
  from public.campaigns
  where id = p_campaign_id;
  v_prioritize_donors := coalesce(v_prioritize_donors, false);
  v_deprioritize_members := coalesce(v_deprioritize_members, false);

  update public.contacts
  set contacted = true,
      contacted_at = now(),
      claimed_by = btrim(p_volunteer_name),
      claimed_at = now(),
      updated_at = now()
  where id = (
    select id from public.contacts
    where campaign_id = p_campaign_id
      and contacted = false
    -- Each expression is constant-false when its setting is off, leaving the
    -- remaining ordering untouched.
    order by (v_prioritize_donors and (tags && array['Donor - Medium', 'Donor - Small']::text[])) desc,
             -- coalesce matters: member_status is nullable, and a bare NULL
             -- would sort last under `asc`, burying the contacts with no status
             -- instead of prioritising them.
             (v_deprioritize_members
               and coalesce(member_status like 'Current%' or member_status like 'New%', false)) asc,
             random()
    limit 1
    for update skip locked
  )
  returning * into claimed;

  return claimed;
end;
$$;
revoke all on function public.claim_next_contact(uuid, text) from public;
grant execute on function public.claim_next_contact(uuid, text) to service_role;
