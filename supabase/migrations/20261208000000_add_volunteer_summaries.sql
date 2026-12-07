-- One row per live volunteer in an organization, for the Volunteers screen:
-- when they last signed in, the campaigns whose roster they're on, how many
-- calls they've logged, and the other spellings merged into them. Done in one
-- query rather than the app stitching together per-volunteer counts.
create or replace function public.volunteer_summaries(p_org_id uuid)
returns table (
  volunteer_id uuid,
  display_name text,
  last_seen_at timestamptz,
  campaign_names text[],
  interaction_count bigint,
  aliases text[]
)
language sql
stable
security definer
set search_path = public
as $$
  select v.id,
         v.display_name,
         v.last_seen_at,
         coalesce((
           select array_agg(c.name order by c.name)
           from public.campaign_volunteers cv
           join public.campaigns c on c.id = cv.campaign_id
           where cv.volunteer_id = v.id
         ), '{}'),
         (select count(*) from public.contact_interactions ci where ci.volunteer_id = v.id),
         coalesce((
           select array_agg(a.display_name order by a.display_name)
           from public.volunteers a
           where a.merged_into_id = v.id
         ), '{}')
  from public.volunteers v
  where v.org_id = p_org_id
    and v.merged_into_id is null
  order by v.display_name;
$$;

revoke all on function public.volunteer_summaries(uuid) from public;
grant execute on function public.volunteer_summaries(uuid) to service_role;

notify pgrst, 'reload schema';
