# Handoff: Contact-Driven Dialer

Status as of 2026-08-19: **merged to `main` locally** (commit `eebda10`), **not pushed to origin**, **not deployed**. Working tree clean, typecheck/lint/tests/build all verified passing on `main` itself.

Full detail lives in:
- Spec: `docs/superpowers/specs/2026-08-18-contact-driven-dialer-design.md`
- Implementation plan: `docs/superpowers/plans/2026-08-18-contact-driven-dialer.md`

(The task-by-task review ledger was scratch-only by design and no longer exists — git history plus these two docs are the record now.)

## What shipped

Replaced manual phone-number entry with a contact-driven flow: volunteers claim a random contact via "Next Contact" (never seeing the phone number), place the call with the existing controls, then must submit a required feedback form before the next contact unlocks. Feedback syncs to Qomon's API in the background. Login now requires a name. Plus a call-script reminder and a CSV import script for seeding contacts.

## Must do before this works at all

1. **Apply the 5 new migrations** — they were written and self-reviewed but never run against any database (deliberately, to avoid touching your real Supabase project autonomously). In order:
   ```
   supabase/migrations/20260819000000_add_contacts.sql
   supabase/migrations/20260819000100_alter_call_audit_for_contacts.sql
   supabase/migrations/20260819000200_add_contact_interactions.sql
   supabase/migrations/20260819000300_add_qomon_sync_tables.sql
   supabase/migrations/20260819000400_contact_interactions_call_id_set_null.sql
   ```
   Run via `supabase db push` or paste into the SQL editor, per this repo's existing convention.

2. **Set new env vars** (see `.env.example` for the full list): `QOMON_API_KEY`, `QOMON_API_BASE_URL`, `CRON_SECRET`.

3. **Seed contacts**: `npm run import-contacts -- path/to/file.csv` (needs `SUPABASE_SERVICE_ROLE_KEY` in the environment). CSV columns: `qomon_id,first_name,last_name,phone,total_donations,member_status`.

4. **Decide whether to push** — nothing has gone to `origin` yet.

## Known follow-ups (none block launch, but don't lose track)

- **Vercel Cron is deliberately disabled** (`vercel.ts` → `crons: []`) — you chose to handle Qomon sync failures manually via `qomon_sync_log` instead of an automated retry. The `/api/qomon/sync` route still works if triggered manually or the cron is re-enabled.
- **Before ever re-enabling that cron**: `listUnsyncedInteractions()`'s retry-batch query can hit a URL-length ceiling around ~300+ unsynced rows (`src/lib/qomon/supabase-sync-repository.ts`). Latent today only because the cron is off.
- **Two unconfirmed Qomon endpoint shapes** — `PATCH /contacts/{id}` body and the interaction-tags list/create endpoints were built against docs, not a live account. Verify against a real Qomon space before the first production sync.
- **The double-claim guard's regression test is vacuous** (`src/test/dialer.test.tsx`) — the production fix is verified correct (prevents a fast double-click from burning two contacts), but the test doesn't actually exercise the race. Low priority fix, documented in the plan file.
- **3 high-severity npm advisories**, all from one dev-only chain (`@vercel/config` → `@vercel/routing-utils` → `path-to-regexp`, used only for the disabled cron's type import, stripped at build time). Not urgent, but `npm audit` will show them.
- **member_status vs. Qomon's "level of support"** — worth confirming these should stay two separate concepts once you're looking at real Qomon data (see spec §3.1).
