alter table public.call_audit
  rename column volunteer_email to volunteer_name;

alter table public.call_audit
  add column contact_id uuid references public.contacts(id);

drop function if exists public.reserve_call_session(uuid, text, text, uuid);

create or replace function public.reserve_call_session(
  p_user_id uuid,
  p_volunteer_name text,
  p_contact_id uuid,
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

  select phone_e164 into v_destination_e164
  from public.contacts
  where id = p_contact_id;

  if v_destination_e164 is null then
    raise exception using errcode = 'P0001', message = 'CONTACT_NOT_FOUND';
  end if;

  insert into public.call_audit (
    id,
    user_id,
    volunteer_name,
    contact_id,
    destination_e164,
    conference_name,
    idempotency_key
  ) values (
    new_id,
    p_user_id,
    btrim(p_volunteer_name),
    p_contact_id,
    v_destination_e164,
    'call_' || replace(new_id::text, '-', ''),
    p_idempotency_key
  ) returning * into created;

  return created;
end;
$$;

revoke all on function public.reserve_call_session(uuid, text, uuid, uuid, integer) from public;
grant execute on function public.reserve_call_session(uuid, text, uuid, uuid, integer) to service_role;
