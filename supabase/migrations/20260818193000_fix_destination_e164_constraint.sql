alter table public.call_audit
  drop constraint if exists call_audit_destination_e164_check;

alter table public.call_audit
  add constraint call_audit_destination_e164_check
  check (destination_e164 ~ '^[+]1[2-9][0-9]{9}$');
