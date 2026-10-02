-- The callback fields (contact asked to be rung back, and roughly when) went
-- live for every campaign at once. Most campaigns have no use for them, and an
-- unused field on the feedback form is one more thing between a volunteer and
-- the next call -- so the whole section becomes opt-in per campaign.
--
-- Defaults to false, including for every campaign that already exists: nobody
-- has been able to record a callback since 2026-09-28 anyway (the columns the
-- app writes were missing from production), so there is no working behaviour
-- to preserve by defaulting it on.
--
-- Unlike sync_to_qomon this is an ordinary presentation setting with no way to
-- lose data by flipping it, so it gets an admin toggle.

alter table public.campaigns
  add column if not exists callbacks_enabled boolean not null default false;

comment on column public.campaigns.callbacks_enabled is
  'When true, the feedback form offers the callback-requested fields for this campaign. Off by default; callbacks submitted for a campaign with this off are discarded server-side.';
