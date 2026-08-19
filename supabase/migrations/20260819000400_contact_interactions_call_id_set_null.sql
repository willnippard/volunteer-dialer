-- contact_interactions.call_id was created (20260819000200) with the default
-- ON DELETE NO ACTION. contact_interactions is intentionally never purged
-- (spec §3.3), while call_audit rows older than 90 days are deleted nightly
-- by the pg_cron job scheduled in 20260818000000. Once real
-- contact_interactions rows reference old call_audit rows — the normal
-- steady-state case — that nightly DELETE hits this FK and the whole
-- transaction rolls back, silently and permanently, since nothing watches
-- cron.job_run_details.
--
-- call_id is already nullable and the spec already treats a null call_id as
-- valid (a call could end before a call_audit row exists in edge cases), so
-- ON DELETE SET NULL is exactly the intended semantics here: keep the
-- interaction record, drop the dangling pointer to the purged call_audit row.
alter table public.contact_interactions
  drop constraint if exists contact_interactions_call_id_fkey;

alter table public.contact_interactions
  add constraint contact_interactions_call_id_fkey
  foreign key (call_id) references public.call_audit(id) on delete set null;
