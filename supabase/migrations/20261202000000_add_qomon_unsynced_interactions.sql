-- The retry route used to read the oldest 1000 contact_interactions and filter
-- them for unsynced targets in the app. Once a deployment passed 1000
-- interactions, anything newer than the 1000th could never be retried: in
-- production that stranded 119 support levels from November. This returns the
-- interactions that still need a Qomon sync directly, however old or new.
--
-- A target still needs syncing when it has no successful attempt and fewer
-- than p_max_attempts failed ones; support_level only counts when the
-- volunteer picked one. Campaigns with sync_to_qomon off are left out
-- entirely, as before. Oldest first, so a contact's latest support level is
-- the one Qomon ends up with.
create or replace function public.qomon_unsynced_interactions(p_limit integer, p_max_attempts integer)
returns table (contact_interaction_id uuid, needs_interaction boolean, needs_support_level boolean)
language sql
stable
security definer
set search_path = public
as $$
  with attempts as (
    select l.contact_interaction_id, l.target,
           bool_or(l.success) as succeeded,
           count(*) filter (where not l.success) as failures
    from public.qomon_sync_log l
    group by l.contact_interaction_id, l.target
  ),
  candidates as (
    select ci.id, ci.created_at,
      (not coalesce(ai.succeeded, false) and coalesce(ai.failures, 0) < p_max_attempts) as needs_interaction,
      (ci.support_level is not null
        and not coalesce(asl.succeeded, false)
        and coalesce(asl.failures, 0) < p_max_attempts) as needs_support_level
    from public.contact_interactions ci
    join public.campaigns c on c.id = ci.campaign_id and c.sync_to_qomon
    left join attempts ai on ai.contact_interaction_id = ci.id and ai.target = 'interaction'
    left join attempts asl on asl.contact_interaction_id = ci.id and asl.target = 'support_level'
  )
  select id, needs_interaction, needs_support_level
  from candidates
  where needs_interaction or needs_support_level
  order by created_at
  limit p_limit;
$$;

revoke all on function public.qomon_unsynced_interactions(integer, integer) from public;
grant execute on function public.qomon_unsynced_interactions(integer, integer) to service_role;
