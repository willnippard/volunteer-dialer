-- The same Qomon contact can now be in more than one campaign -- a phone bank
-- and a text blast in one organization, or two organizations sharing a Qomon
-- account. Each campaign still holds a person at most once.
--
-- Ships with the release whose import script upserts on (campaign_id,
-- qomon_id); the previous release's script upserts on qomon_id alone and
-- stops working once this runs.
alter table public.contacts drop constraint contacts_qomon_id_key;
alter table public.contacts add constraint contacts_campaign_qomon_id_key unique (campaign_id, qomon_id);

notify pgrst, 'reload schema';
