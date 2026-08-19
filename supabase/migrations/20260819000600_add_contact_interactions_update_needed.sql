-- Lets a volunteer flag that a contact's info is stale/wrong (address,
-- number, name, etc.) without blocking on the outcome/support-level fields.
-- Synced to Qomon as an additional "update needed" tag on the interaction
-- (see src/lib/qomon/sync.ts), alongside the free-text detail.
--
-- data_team_notes is separate from the existing `notes` column ("Notes on
-- call" in the UI, which syncs to Qomon as the interaction comment):
-- data_team_notes is for this org's own data team and is deliberately never
-- sent to Qomon.
alter table public.contact_interactions
  add column update_needed boolean not null default false,
  add column update_needed_notes text,
  add column data_team_notes text;
