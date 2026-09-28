begin;

-- Free-text note captured when door staff add a walk-in: who they came with,
-- what they asked for, anything the person reconciling them into Qomon
-- afterwards would want to know. Nullable and unconstrained on purpose -- it is
-- typed one-handed at a loud entrance.
alter table public.event_contacts
  add column if not exists notes text;

-- Keep migrate.ts's history in step, since this is being applied by hand.
insert into public.schema_migrations (version)
  values ('20260928000000_add_event_contact_notes.sql')
  on conflict (version) do nothing;

commit;

select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'event_contacts' and column_name = 'notes';
