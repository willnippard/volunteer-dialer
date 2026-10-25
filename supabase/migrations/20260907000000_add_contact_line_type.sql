-- Line type (mobile / landline / voip) per contact, from a one-time paid
-- lookup against Telnyx's LRN data -- see scripts/lookup-line-types.ts.
--
-- Two columns for the answer, not one, on purpose:
--
--   line_type      the normalized value the app reads.
--   line_type_raw  the provider's own string, stored verbatim.
--
-- Every lookup costs real money and the list is ~12k numbers, so a
-- classification we got wrong must be fixable without paying again. Keeping
-- the raw string means a re-map is a SQL update, not another billing run.
--
-- line_type_checked_at doubles as the resume marker: the script only looks up
-- numbers where it is null, so an interrupted run picks up where it stopped.
alter table public.contacts
  add column line_type text,
  add column line_type_raw text,
  add column line_type_carrier text,
  add column line_type_checked_at timestamptz;

alter table public.contacts
  add constraint contacts_line_type_check
  check (line_type is null or line_type in ('mobile', 'landline', 'voip', 'tollfree', 'unknown'));

-- The script's work queue. Partial index so it stays small once most of the
-- list has been checked.
create index contacts_line_type_pending_idx
  on public.contacts (line_type_checked_at)
  where line_type_checked_at is null;
