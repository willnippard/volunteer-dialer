alter table public.campaigns
  add column form_config jsonb not null default '{
    "outcomeOptions": [
      {"value": "reached", "label": "Reached", "qomonTag": "contacted"},
      {"value": "voicemail", "label": "Left voicemail", "qomonTag": "left voicemail"},
      {"value": "no_answer", "label": "No answer", "qomonTag": "contacted - no response"},
      {"value": "wrong_number", "label": "Wrong number", "qomonTag": "wrong number"},
      {"value": "do_not_call", "label": "Do not call", "qomonTag": "do not call"}
    ],
    "showSupportLevel": true,
    "showUpdateNeeded": true,
    "showNotes": true,
    "customFields": []
  }'::jsonb;

alter table public.contact_interactions
  add column custom_field_answers jsonb not null default '[]'::jsonb;

alter table public.contact_interactions
  drop constraint contact_interactions_outcome_check;

alter table public.contact_interactions
  add constraint contact_interactions_outcome_not_blank check (length(btrim(outcome)) > 0);
