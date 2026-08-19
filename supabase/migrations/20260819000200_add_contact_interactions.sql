create table public.contact_interactions (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id),
  call_id uuid references public.call_audit(id),
  volunteer_name text not null,
  outcome text not null,
  notes text,
  support_level text,
  created_at timestamptz not null default now(),
  constraint contact_interactions_outcome_check check (
    outcome in ('reached', 'voicemail', 'no_answer', 'wrong_number', 'do_not_call')
  )
);

create index contact_interactions_contact_id_idx on public.contact_interactions (contact_id);

alter table public.contact_interactions enable row level security;
revoke all on table public.contact_interactions from anon, authenticated;
