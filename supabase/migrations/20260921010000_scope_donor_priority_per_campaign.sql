-- Donor prioritisation shipped switched on for every campaign, which was
-- broader than intended: only BC Members should reorder its queue for now.
-- Rather than naming a campaign inside the function, each campaign carries its
-- own flag, so turning this on for another campaign is an update rather than a
-- migration.
--
-- Default false: a campaign created from here on dials in plain random order
-- until someone deliberately turns prioritisation on.

alter table public.campaigns
  add column if not exists prioritize_donors boolean not null default false;

comment on column public.campaigns.prioritize_donors is
  'When true, claim_next_contact serves contacts tagged "Donor - Medium" or "Donor - Small" before the rest of this campaign.';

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
  v_prioritize boolean;
begin
  -- coalesce: an unknown campaign yields NULL, and `NULL and true` would sort
  -- as NULL rather than falling back to plain random order.
  select coalesce(prioritize_donors, false) into v_prioritize
  from public.campaigns
  where id = p_campaign_id;
  v_prioritize := coalesce(v_prioritize, false);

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
    -- With the flag off this expression is false for every row, leaving the
    -- original `order by random()` behaviour exactly as it was.
    order by (v_prioritize and (tags && array['Donor - Medium', 'Donor - Small']::text[])) desc,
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

-- The one campaign that wants it today. No-op on a database without this slug.
update public.campaigns set prioritize_donors = true where slug = 'bc-members';
