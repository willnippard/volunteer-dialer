-- Contact progress for a campaign's admin screen.
--
-- "called" deliberately counts distinct contacts that have a
-- contact_interactions row rather than contacts.contacted: that column is set
-- by claim_next_contact the moment a contact is handed to a volunteer (and
-- cleared again on skip), so it counts check-outs, including ones where the
-- volunteer closed the tab without ever dialling. Every outcome counts as
-- called -- no_answer and voicemail included -- because the call was still
-- placed. PostgREST can't express count(distinct ...), hence a function.
create or replace function public.campaign_contact_stats(p_campaign_id uuid)
returns table (total bigint, called bigint, claimed bigint)
language sql
stable
security definer
set search_path = public
as $$
  select
    (select count(*) from public.contacts
      where campaign_id = p_campaign_id) as total,
    (select count(distinct contact_id) from public.contact_interactions
      where campaign_id = p_campaign_id) as called,
    (select count(*) from public.contacts
      where campaign_id = p_campaign_id and contacted) as claimed;
$$;

revoke all on function public.campaign_contact_stats(uuid) from public;
grant execute on function public.campaign_contact_stats(uuid) to service_role;

create index if not exists contact_interactions_campaign_contact_idx
  on public.contact_interactions (campaign_id, contact_id);
