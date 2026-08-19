-- Existing Qomon tags on the contact (e.g. donor/volunteer segments), shown
-- to the volunteer for call context. Imported via the CSV importer today;
-- a live Qomon sync could refresh this later the same way
-- refreshSupportLevels() does for support levels.
alter table public.contacts
  add column tags text[] not null default '{}';
