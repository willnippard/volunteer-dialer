-- The real Qomon export also carries city/province/riding and a preferred
-- language per contact, none of which existed in the initial contacts
-- schema (20260819000000). Same treatment as member_status: display-only
-- free-text import context, not synced back to Qomon -- see spec §3.1.
alter table public.contacts
  add column preferred_language text,
  add column city text,
  add column riding text,
  add column province text;
