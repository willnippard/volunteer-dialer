create table public.qomon_support_levels (
  id uuid primary key default gen_random_uuid(),
  qomon_option_id bigint not null,
  label text not null,
  is_active boolean not null default true,
  synced_at timestamptz not null default now(),
  constraint qomon_support_levels_option_id_key unique (qomon_option_id)
);

create table public.qomon_sync_log (
  id uuid primary key default gen_random_uuid(),
  contact_interaction_id uuid not null references public.contact_interactions(id),
  target text not null,
  success boolean not null,
  http_status integer,
  error_message text,
  attempted_at timestamptz not null default now(),
  constraint qomon_sync_log_target_check check (target in ('interaction', 'support_level'))
);

create index qomon_sync_log_interaction_idx on public.qomon_sync_log (contact_interaction_id, target);

create table public.qomon_interaction_tags (
  id uuid primary key default gen_random_uuid(),
  qomon_tag_id bigint not null,
  label text not null,
  created_at timestamptz not null default now(),
  constraint qomon_interaction_tags_label_key unique (label)
);

alter table public.qomon_support_levels enable row level security;
alter table public.qomon_sync_log enable row level security;
alter table public.qomon_interaction_tags enable row level security;

revoke all on table public.qomon_support_levels from anon, authenticated;
revoke all on table public.qomon_sync_log from anon, authenticated;
revoke all on table public.qomon_interaction_tags from anon, authenticated;
