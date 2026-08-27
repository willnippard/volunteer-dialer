-- Lets a volunteer flag that a contact asked to be called back, and record
-- their rough availability (we don't have full datetime precision from a
-- volunteer's memory of a phone conversation, so this deliberately captures
-- day-of-week and time-of-day preferences instead of a specific timestamp).
-- Synced to Qomon as an additional "callback requested" tag on the
-- interaction (see src/lib/qomon/sync.ts), alongside a free-text summary
-- folded into the interaction note.
--
-- callback_days/callback_times are left empty when the contact is fine with
-- any time -- there's no separate "anytime" flag; callback_requested = true
-- with both arrays empty *is* "anytime".
alter table public.contact_interactions
  add column callback_requested boolean not null default false,
  add column callback_days text[] not null default '{}',
  add column callback_times text[] not null default '{}';

alter table public.contact_interactions
  add constraint contact_interactions_callback_days_check check (
    callback_days <@ array['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']::text[]
  ),
  add constraint contact_interactions_callback_times_check check (
    callback_times <@ array['morning', 'afternoon', 'evening']::text[]
  );
