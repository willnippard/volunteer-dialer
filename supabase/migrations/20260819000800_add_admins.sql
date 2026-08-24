create table public.admins (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_normalized text generated always as (lower(btrim(name))) stored,
  password_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint admins_name_normalized_key unique (name_normalized),
  constraint admins_name_not_blank check (length(name_normalized) > 0)
);

create trigger admins_set_updated_at
before update on public.admins
for each row execute function public.set_updated_at();

alter table public.admins enable row level security;

revoke all on table public.admins from anon, authenticated;
