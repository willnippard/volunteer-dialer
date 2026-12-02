-- Qomon sets a contact's level of support through POST /contacts/upsert,
-- which takes the level-of-support form's id and the option's technical value
-- ("undecided"), not the option id stored in qomon_option_id. Both are filled
-- by the support-level refresh in /api/qomon/sync; until that runs, rows have
-- nulls here and support-level syncs log a failure the cron later retries.
alter table public.qomon_support_levels
  add column qomon_form_id bigint,
  add column qomon_value text;
