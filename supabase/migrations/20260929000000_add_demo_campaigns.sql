-- A demo campaign exists to be called over and over. The same contact has to
-- come back to the top of the queue after every call, so a demo claim
-- deliberately does not consume the contact the way a real one does.
--
-- Two things change when campaigns.is_demo is true:
--   1. claim_next_contact ignores `contacted` when picking a row and leaves it
--      false afterwards, so the pool never drains.
--   2. Interactions logged in the campaign are never pushed to Qomon. That is
--      enforced in the app layer -- see SupabaseQomonSyncRepository -- because
--      the sync runs there, not in the database.
--
-- claimed_by/claimed_at are still stamped on a demo claim: the dialer's Skip
-- button releases a contact by matching the claim (contacts.claimed_by), and
-- the admin screen reports who currently holds one. Leaving them unset would
-- break Skip in exactly the campaign people use to demonstrate it.

alter table public.campaigns
  add column if not exists is_demo boolean not null default false;

comment on column public.campaigns.is_demo is
  'When true, claim_next_contact leaves contacts.contacted false so the same contact can be dialled repeatedly, and interactions in this campaign are never synced to Qomon.';

-- contacts_available_idx is partial (`where contacted = false`), so it cannot
-- serve the demo branch below, which deliberately has no `contacted` filter.
-- Without this a demo claim would sequentially scan every contact in the table
-- to find the campaign's handful of rows.
create index if not exists contacts_campaign_idx on public.contacts (campaign_id);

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
  v_is_demo boolean;
begin
  select coalesce(prioritize_donors, false),
         coalesce(deprioritize_members, false),
         coalesce(is_demo, false)
    into v_prioritize_donors, v_deprioritize_members, v_is_demo
  from public.campaigns
  where id = p_campaign_id;
  v_prioritize_donors := coalesce(v_prioritize_donors, false);
  v_deprioritize_members := coalesce(v_deprioritize_members, false);
  v_is_demo := coalesce(v_is_demo, false);

  -- Two separate statements rather than one with `(v_is_demo or contacted =
  -- false)` in the WHERE clause. That OR would hide `contacted = false` behind
  -- a plpgsql parameter the planner cannot see through, costing every real
  -- campaign the use of the partial contacts_available_idx. The real branch
  -- below is therefore left exactly as it was before demo campaigns existed.
  if v_is_demo then
    update public.contacts
    set contacted = false,
        contacted_at = null,
        claimed_by = btrim(p_volunteer_name),
        claimed_at = now(),
        updated_at = now()
    where id = (
      select id from public.contacts
      where campaign_id = p_campaign_id
      -- No donor/member ordering here: a demo campaign is a handful of
      -- contacts that are all meant to be reachable, so the settings have
      -- nothing to sort.
      order by random()
      limit 1
      for update skip locked
    )
    returning * into claimed;

    return claimed;
  end if;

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
