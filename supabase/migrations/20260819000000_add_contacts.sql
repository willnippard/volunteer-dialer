create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  qomon_id bigint not null,
  first_name text not null,
  last_name text not null,
  phone_e164 text not null,
  total_donations numeric not null default 0,
  member_status text,
  contacted boolean not null default false,
  contacted_at timestamptz,
  claimed_by text,
  claimed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contacts_qomon_id_key unique (qomon_id),
  constraint contacts_phone_e164_check check (phone_e164 ~ '^[+]1[2-9][0-9]{9}$'),
  constraint contacts_first_name_not_blank check (length(btrim(first_name)) > 0),
  constraint contacts_last_name_not_blank check (length(btrim(last_name)) > 0)
);

create index contacts_available_idx on public.contacts (contacted) where contacted = false;

create trigger contacts_set_updated_at
before update on public.contacts
for each row execute function public.set_updated_at();

alter table public.contacts enable row level security;
revoke all on table public.contacts from anon, authenticated;

create or replace function public.claim_next_contact(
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
    where contacted = false
    order by random()
    limit 1
    for update skip locked
  )
  returning * into claimed;

  return claimed;
end;
$$;

revoke all on function public.claim_next_contact(text) from public;
grant execute on function public.claim_next_contact(text) to service_role;
