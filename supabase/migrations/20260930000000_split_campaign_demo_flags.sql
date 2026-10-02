-- is_demo bundled two unrelated decisions: "hand this contact out again after
-- every call", and "never tell Qomon about it". Those turn out to be
-- independent -- a campaign for exercising the Qomon path itself wants the
-- first without the second -- so they separate into two flags here, the same
-- way prioritize_donors and deprioritize_members are independent.
--
--   repeat_contacts  demo and test campaigns: the pool never drains.
--   sync_to_qomon    on for every real campaign; off for demos.
--
-- The rename is guarded rather than bare, so this is safe to apply by hand
-- and safe to re-run.

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'is_demo'
  ) then
    alter table public.campaigns rename column is_demo to repeat_contacts;
  end if;
end $$;

alter table public.campaigns
  add column if not exists sync_to_qomon boolean not null default true;

-- Every campaign carrying the old flag was a demo campaign, and under the old
-- meaning that implied no Qomon sync. Preserve that rather than letting the
-- new column's default silently switch demo calls on to the real CRM.
update public.campaigns set sync_to_qomon = false where repeat_contacts;

comment on column public.campaigns.repeat_contacts is
  'When true, claim_next_contact leaves contacts.contacted false so the same contact can be dialled repeatedly. Set for demo and test campaigns.';

comment on column public.campaigns.sync_to_qomon is
  'When false, interactions in this campaign are never pushed to Qomon (enforced in the app layer -- see SupabaseQomonSyncRepository). Off for demo campaigns; on everywhere else, including test campaigns that exist to exercise the sync.';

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
  v_repeat_contacts boolean;
begin
  select coalesce(prioritize_donors, false),
         coalesce(deprioritize_members, false),
         coalesce(repeat_contacts, false)
    into v_prioritize_donors, v_deprioritize_members, v_repeat_contacts
  from public.campaigns
  where id = p_campaign_id;
  v_prioritize_donors := coalesce(v_prioritize_donors, false);
  v_deprioritize_members := coalesce(v_deprioritize_members, false);
  v_repeat_contacts := coalesce(v_repeat_contacts, false);

  -- Two separate statements rather than one with `(v_repeat_contacts or
  -- contacted = false)` in the WHERE clause. That OR would hide `contacted =
  -- false` behind a plpgsql parameter the planner cannot see through, costing
  -- every real campaign the use of the partial contacts_available_idx. The
  -- real branch below is therefore left exactly as it has always been.
  if v_repeat_contacts then
    update public.contacts
    set contacted = false,
        contacted_at = null,
        claimed_by = btrim(p_volunteer_name),
        claimed_at = now(),
        updated_at = now()
    where id = (
      select id from public.contacts
      where campaign_id = p_campaign_id
      -- No donor/member ordering here: a repeating campaign is a handful of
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
