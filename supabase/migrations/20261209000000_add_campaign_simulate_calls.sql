-- A campaign with simulated calls never reaches Twilio: the call rings,
-- connects and ends in the dialer and the database only. It exists for demos
-- and training, so it's set when such a campaign is created (by
-- scripts/seed-demo-organization.ts) and has no switch in the app -- a real
-- campaign must never be flipped to calls that quietly go nowhere.
alter table public.campaigns add column simulate_calls boolean not null default false;

comment on column public.campaigns.simulate_calls is
  'When true, calls in this campaign are simulated end to end and never placed through Twilio. Demo and training campaigns only.';

notify pgrst, 'reload schema';
