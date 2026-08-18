create extension if not exists pgcrypto;
create extension if not exists pg_cron with schema pg_catalog;

create type public.call_status as enum (
  'preparing',
  'connecting',
  'ringing',
  'active',
  'voicemail_requested',
  'voicemail_playing',
  'completed',
  'busy',
  'no_answer',
  'failed',
  'canceled'
);

create type public.voicemail_state as enum (
  'not_requested',
  'requested',
  'playing',
  'completed',
  'failed'
);

create table public.approved_users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  email_normalized text generated always as (lower(btrim(email))) stored,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint approved_users_email_normalized_key unique (email_normalized),
  constraint approved_users_email_not_blank check (length(email_normalized) > 3)
);

create table public.call_audit (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  volunteer_email text not null,
  destination_e164 text not null,
  conference_name text not null unique,
  idempotency_key uuid not null,
  status public.call_status not null default 'preparing',
  voicemail_state public.voicemail_state not null default 'not_requested',
  browser_call_sid text unique,
  recipient_call_sid text unique,
  created_at timestamptz not null default now(),
  ringing_at timestamptz,
  answered_at timestamptz,
  ended_at timestamptz,
  voicemail_requested_at timestamptz,
  voicemail_completed_at timestamptz,
  connected_duration_seconds integer,
  failure_code text,
  updated_at timestamptz not null default now(),
  constraint call_audit_idempotency_key unique (user_id, idempotency_key),
  constraint call_audit_destination_e164_check check (destination_e164 ~ '^\\+1[2-9][0-9]{9}$'),
  constraint call_audit_duration_check check (
    connected_duration_seconds is null or connected_duration_seconds >= 0
  ),
  constraint call_audit_browser_sid_check check (
    browser_call_sid is null or browser_call_sid ~ '^CA[0-9a-fA-F]{32}$'
  ),
  constraint call_audit_recipient_sid_check check (
    recipient_call_sid is null or recipient_call_sid ~ '^CA[0-9a-fA-F]{32}$'
  )
);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger approved_users_set_updated_at
before update on public.approved_users
for each row execute function public.set_updated_at();

create unique index call_audit_one_active_per_user
  on public.call_audit (user_id)
  where status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled');

create index call_audit_active_status_idx
  on public.call_audit (status, created_at)
  where status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled');

create index call_audit_created_at_idx on public.call_audit (created_at);

alter table public.approved_users enable row level security;
alter table public.call_audit enable row level security;

revoke all on table public.approved_users from anon, authenticated;
revoke all on table public.call_audit from anon, authenticated;

create or replace function public.reserve_call_session(
  p_user_id uuid,
  p_volunteer_email text,
  p_destination_e164 text,
  p_idempotency_key uuid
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

  if active_count >= 20 then
    raise exception using errcode = 'P0001', message = 'GLOBAL_CALL_LIMIT';
  end if;

  insert into public.call_audit (
    id,
    user_id,
    volunteer_email,
    destination_e164,
    conference_name,
    idempotency_key
  ) values (
    new_id,
    p_user_id,
    lower(btrim(p_volunteer_email)),
    p_destination_e164,
    'call_' || replace(new_id::text, '-', ''),
    p_idempotency_key
  ) returning * into created;

  return created;
end;
$$;

create or replace function public.apply_call_status(
  p_recipient_call_sid text,
  p_status public.call_status,
  p_connected_duration_seconds integer default null,
  p_failure_code text default null
)
returns public.call_audit
language plpgsql
security definer
set search_path = public
as $$
declare
  current_row public.call_audit;
  updated_row public.call_audit;
  is_terminal boolean := p_status in ('completed', 'busy', 'no_answer', 'failed', 'canceled');
begin
  select * into current_row
  from public.call_audit
  where recipient_call_sid = p_recipient_call_sid
  for update;

  if not found then
    return null;
  end if;

  if current_row.status in ('completed', 'busy', 'no_answer', 'failed', 'canceled') then
    return current_row;
  end if;

  if current_row.status in ('active', 'voicemail_requested', 'voicemail_playing')
     and p_status in ('preparing', 'connecting', 'ringing') then
    return current_row;
  end if;

  update public.call_audit
  set status = p_status,
      ringing_at = case when p_status = 'ringing' then coalesce(ringing_at, now()) else ringing_at end,
      answered_at = case when p_status = 'active' then coalesce(answered_at, now()) else answered_at end,
      ended_at = case when is_terminal then coalesce(ended_at, now()) else ended_at end,
      connected_duration_seconds = coalesce(p_connected_duration_seconds, connected_duration_seconds),
      failure_code = coalesce(p_failure_code, failure_code),
      voicemail_state = case
        when is_terminal and voicemail_state in ('requested', 'playing') then 'failed'::public.voicemail_state
        else voicemail_state
      end,
      updated_at = now()
  where id = current_row.id
  returning * into updated_row;

  return updated_row;
end;
$$;

revoke all on function public.reserve_call_session(uuid, text, text, uuid) from public;
revoke all on function public.apply_call_status(text, public.call_status, integer, text) from public;
grant execute on function public.reserve_call_session(uuid, text, text, uuid) to service_role;
grant execute on function public.apply_call_status(text, public.call_status, integer, text) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('voicemail', 'voicemail', false, 10485760, array['audio/mpeg'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

do $$
declare
  existing_job bigint;
begin
  select jobid into existing_job from cron.job where jobname = 'purge-volunteer-call-audit';
  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;

  perform cron.schedule(
    'purge-volunteer-call-audit',
    '17 3 * * *',
    'delete from public.call_audit where created_at < now() - interval ''90 days'''
  );
end;
$$;
