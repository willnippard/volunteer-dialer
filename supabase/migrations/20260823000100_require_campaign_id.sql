alter table public.contacts
  alter column campaign_id set not null;

alter table public.call_audit
  alter column campaign_id set not null;

alter table public.contact_interactions
  alter column campaign_id set not null;
