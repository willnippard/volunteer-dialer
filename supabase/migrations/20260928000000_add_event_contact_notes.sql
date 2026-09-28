-- Free-text note captured when door staff add a walk-in: who they came with,
-- what they asked for, anything the person reconciling them into Qomon
-- afterwards would want to know.
--
-- Nullable and unconstrained on purpose. It is typed one-handed at a loud
-- entrance, so the door should never be blocked by a validation rule here.
alter table public.event_contacts
  add column notes text;
