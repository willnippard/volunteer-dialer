-- Volunteers reach more donors per shift if donors come off the queue first.
-- Contacts carrying either donor tag form one priority band ahead of everyone
-- else; ordering stays random inside each band so two volunteers dialling at
-- once still don't collide on the same contact.
--
-- The band is deliberately not split by tag: "Donor - Medium" and
-- "Donor - Small" rank equally. The 14 contacts carrying both need no special
-- handling -- array overlap is true either way.
--
-- Top donors ("Donor - Large") are NOT excluded here. They are separated by
-- campaign instead: they live in "top-donors", and a global exclusion in this
-- function would stop that campaign from ever queueing its own contacts.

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
begin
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
    -- true sorts ahead of false under `desc`, so the donor band comes first.
    order by (tags && array['Donor - Medium', 'Donor - Small']::text[]) desc,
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
