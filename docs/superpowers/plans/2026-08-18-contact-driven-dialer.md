# Contact-Driven Dialer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace manual phone-number entry with a contact-driven flow: volunteers claim a random contact via "Next Contact," never see the phone number, place the call with existing controls, then must submit a required feedback form (synced to Qomon) before the next contact unlocks.

**Architecture:** A new `contacts` domain (parallel to the existing `calls` domain: `domain.ts` / `service.ts` / `supabase-repository.ts`) owns claiming and feedback. `call_audit` gains a `contact_id` FK and creation now takes a `contactId` instead of a raw destination, resolved server-side. A small `qomon` module (`client.ts` HTTP client, `sync.ts` pure orchestration, `supabase-sync-repository.ts` DB-backed cache/log) pushes confirmed outcomes to Qomon in the background, retried by a Vercel Cron endpoint. The dialer UI becomes a 4-phase state machine (`idle` → `reviewing` → `call` → `feedback`).

**Tech Stack:** Next.js 16 App Router, Supabase (Postgres + service-role client), Twilio Voice SDK (unchanged), vitest + @testing-library/react, `tsx` (new, for the CSV import script), `@vercel/config` (new, for the cron schedule).

**Spec:** `docs/superpowers/specs/2026-08-18-contact-driven-dialer-design.md`

## Global Constraints

- The phone number must never reach the browser at any point — the client only ever sees `id, firstName, lastName, totalDonations, memberStatus` for a contact (spec §5, §12).
- `contacts.qomon_id` maps to Qomon's own contact `id`, never their separate `external_id` field (spec §3.1).
- `contacted = true` is set at "Next Contact" claim time, not at call-outcome time, and is never reset (spec §4).
- Only confirmed, volunteer-submitted call outcomes ever sync to Qomon — the local `contacted` flag itself is never synced (spec §4).
- The CSV import stays a developer-run script (`npm run import-contacts`), not an in-app upload page (spec §11).
- A Qomon sync failure must never block the volunteer from continuing (spec §8.3) — the client only waits on our own DB write.
- New migration timestamps continue the existing `YYYYMMDDHHMMSS_description.sql` convention, after `20260818200000`.

---

### Task 1: Migration — `contacts` table + `claim_next_contact` RPC

**Files:**
- Create: `supabase/migrations/20260819000000_add_contacts.sql`

**Interfaces:**
- Consumes: `public.set_updated_at()` trigger function (already defined in `supabase/migrations/20260818000000_initial.sql:70-79`).
- Produces: `public.contacts` table (`id, qomon_id, first_name, last_name, phone_e164, total_donations, member_status, contacted, contacted_at, claimed_by, claimed_at, created_at, updated_at`) and `public.claim_next_contact(p_volunteer_name text) returns public.contacts` RPC — both consumed by Task 9's `SupabaseContactRepository`.

- [ ] **Step 1: Write the migration**

```sql
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  qomon_id bigint not null,
  first_name text not null,
  last_name text not null,
  phone_e164 text not null,
  total_donations numeric not null default 0,
  member_status text,
  contacted boolean not null default false,
  contacted_at timestamptz,
  claimed_by text,
  claimed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contacts_qomon_id_key unique (qomon_id),
  constraint contacts_phone_e164_check check (phone_e164 ~ '^[+]1[2-9][0-9]{9}$'),
  constraint contacts_first_name_not_blank check (length(btrim(first_name)) > 0),
  constraint contacts_last_name_not_blank check (length(btrim(last_name)) > 0)
);

create index contacts_available_idx on public.contacts (contacted) where contacted = false;

create trigger contacts_set_updated_at
before update on public.contacts
for each row execute function public.set_updated_at();

alter table public.contacts enable row level security;
revoke all on table public.contacts from anon, authenticated;

create or replace function public.claim_next_contact(
  p_volunteer_name text
)
returns public.contacts
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.contacts;
begin
  update public.contacts
  set contacted = true,
      contacted_at = now(),
      claimed_by = btrim(p_volunteer_name),
      claimed_at = now(),
      updated_at = now()
  where id = (
    select id from public.contacts
    where contacted = false
    order by random()
    limit 1
    for update skip locked
  )
  returning * into claimed;

  return claimed;
end;
$$;

revoke all on function public.claim_next_contact(text) from public;
grant execute on function public.claim_next_contact(text) to service_role;
```

- [ ] **Step 2: Apply and verify**

Run: `supabase db push` (or paste the file into the linked project's SQL editor, matching the existing convention documented in `README.md`).
Expected: command reports success with no errors; `select * from public.contacts limit 1;` in the SQL editor returns zero rows with no error.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/20260819000000_add_contacts.sql
git commit -m "Add contacts table and claim_next_contact RPC"
```

---

### Task 2: Migration — alter `call_audit` for contacts

**Files:**
- Create: `supabase/migrations/20260819000100_alter_call_audit_for_contacts.sql`

**Interfaces:**
- Consumes: `public.contacts` (Task 1).
- Produces: `call_audit.contact_id`, `call_audit.volunteer_name` (renamed from `volunteer_email`), and `public.reserve_call_session(p_user_id uuid, p_volunteer_name text, p_contact_id uuid, p_idempotency_key uuid) returns public.call_audit` — consumed by Task 7's `SupabaseCallRepository.reserve`.

- [ ] **Step 1: Write the migration**

```sql
alter table public.call_audit
  rename column volunteer_email to volunteer_name;

alter table public.call_audit
  add column contact_id uuid references public.contacts(id);

drop function if exists public.reserve_call_session(uuid, text, text, uuid);

create or replace function public.reserve_call_session(
  p_user_id uuid,
  p_volunteer_name text,
  p_contact_id uuid,
  p_idempotency_key uuid
)
returns public.call_audit
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.call_audit;
  active_count integer;
  created public.call_audit;
  new_id uuid := gen_random_uuid();
  v_destination_e164 text;
begin
  perform pg_advisory_xact_lock(hashtext('volunteer-dialer-active-calls'));

  update public.call_audit
  set status = 'failed',
      ended_at = coalesce(ended_at, now()),
      failure_code = coalesce(failure_code, 'STALE_SESSION'),
      updated_at = now()
  where status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled')
    and created_at < now() - interval '2 hours';

  select * into existing
  from public.call_audit
  where user_id = p_user_id and idempotency_key = p_idempotency_key;

  if found then
    return existing;
  end if;

  if exists (
    select 1 from public.call_audit
    where user_id = p_user_id
      and status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled')
  ) then
    raise exception using errcode = 'P0001', message = 'USER_ALREADY_ACTIVE';
  end if;

  select count(*) into active_count
  from public.call_audit
  where status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled');

  if active_count >= 20 then
    raise exception using errcode = 'P0001', message = 'GLOBAL_CALL_LIMIT';
  end if;

  select phone_e164 into v_destination_e164
  from public.contacts
  where id = p_contact_id;

  if v_destination_e164 is null then
    raise exception using errcode = 'P0001', message = 'CONTACT_NOT_FOUND';
  end if;

  insert into public.call_audit (
    id,
    user_id,
    volunteer_name,
    contact_id,
    destination_e164,
    conference_name,
    idempotency_key
  ) values (
    new_id,
    p_user_id,
    btrim(p_volunteer_name),
    p_contact_id,
    v_destination_e164,
    'call_' || replace(new_id::text, '-', ''),
    p_idempotency_key
  ) returning * into created;

  return created;
end;
$$;

revoke all on function public.reserve_call_session(uuid, text, uuid, uuid) from public;
grant execute on function public.reserve_call_session(uuid, text, uuid, uuid) to service_role;
```

- [ ] **Step 2: Apply and verify**

Run: `supabase db push` (or the SQL editor).
Expected: success with no errors; `select volunteer_name, contact_id from public.call_audit limit 1;` runs without error (column exists even though the table may be empty).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/20260819000100_alter_call_audit_for_contacts.sql
git commit -m "Link call_audit to contacts and rename volunteer_email to volunteer_name"
```

---

### Task 3: Migration — `contact_interactions` table

**Files:**
- Create: `supabase/migrations/20260819000200_add_contact_interactions.sql`

**Interfaces:**
- Consumes: `public.contacts` (Task 1), `public.call_audit` (existing).
- Produces: `public.contact_interactions` table (`id, contact_id, call_id, volunteer_name, outcome, notes, support_level, created_at`) — consumed by Task 9's `SupabaseContactRepository.insertInteraction`.

- [ ] **Step 1: Write the migration**

```sql
create table public.contact_interactions (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id),
  call_id uuid references public.call_audit(id),
  volunteer_name text not null,
  outcome text not null,
  notes text,
  support_level text,
  created_at timestamptz not null default now(),
  constraint contact_interactions_outcome_check check (
    outcome in ('reached', 'voicemail', 'no_answer', 'wrong_number', 'do_not_call')
  )
);

create index contact_interactions_contact_id_idx on public.contact_interactions (contact_id);

alter table public.contact_interactions enable row level security;
revoke all on table public.contact_interactions from anon, authenticated;
```

- [ ] **Step 2: Apply and verify**

Run: `supabase db push` (or the SQL editor).
Expected: success with no errors.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/20260819000200_add_contact_interactions.sql
git commit -m "Add contact_interactions table"
```

---

### Task 4: Migration — Qomon sync-support tables

**Files:**
- Create: `supabase/migrations/20260819000300_add_qomon_sync_tables.sql`

**Interfaces:**
- Consumes: `public.contact_interactions` (Task 3).
- Produces: `public.qomon_support_levels` (`id, qomon_option_id, label, is_active, synced_at`), `public.qomon_sync_log` (`id, contact_interaction_id, target, success, http_status, error_message, attempted_at`), `public.qomon_interaction_tags` (`id, qomon_tag_id, label, created_at`) — all consumed by Task 12's `SupabaseQomonSyncRepository`.

- [ ] **Step 1: Write the migration**

```sql
create table public.qomon_support_levels (
  id uuid primary key default gen_random_uuid(),
  qomon_option_id bigint not null,
  label text not null,
  is_active boolean not null default true,
  synced_at timestamptz not null default now(),
  constraint qomon_support_levels_option_id_key unique (qomon_option_id)
);

create table public.qomon_sync_log (
  id uuid primary key default gen_random_uuid(),
  contact_interaction_id uuid not null references public.contact_interactions(id),
  target text not null,
  success boolean not null,
  http_status integer,
  error_message text,
  attempted_at timestamptz not null default now(),
  constraint qomon_sync_log_target_check check (target in ('interaction', 'support_level'))
);

create index qomon_sync_log_interaction_idx on public.qomon_sync_log (contact_interaction_id, target);

create table public.qomon_interaction_tags (
  id uuid primary key default gen_random_uuid(),
  qomon_tag_id bigint not null,
  label text not null,
  created_at timestamptz not null default now(),
  constraint qomon_interaction_tags_label_key unique (label)
);

alter table public.qomon_support_levels enable row level security;
alter table public.qomon_sync_log enable row level security;
alter table public.qomon_interaction_tags enable row level security;

revoke all on table public.qomon_support_levels from anon, authenticated;
revoke all on table public.qomon_sync_log from anon, authenticated;
revoke all on table public.qomon_interaction_tags from anon, authenticated;
```

- [ ] **Step 2: Apply and verify**

Run: `supabase db push` (or the SQL editor).
Expected: success with no errors.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/20260819000300_add_qomon_sync_tables.sql
git commit -m "Add Qomon sync-support tables (support levels, sync log, interaction tags)"
```

---

### Task 5: Session gains a volunteer name

**Files:**
- Modify: `src/lib/auth/session.ts`
- Modify: `src/test/session.test.ts`

**Interfaces:**
- Produces: `Session { id: string; name: string }`, `signSessionToken(secret: string, sessionId: string, name: string, expiresAtMs: number): string`, `verifySessionToken(secret: string, token: string, now?: number): { sessionId: string; name: string } | null` — consumed by Task 6 (login route), Task 7 (`user.name` in call creation), Task 9/13 (`user.name` in interaction submission).

- [ ] **Step 1: Update the failing tests first**

Replace the full contents of `src/test/session.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken } from "@/lib/auth/session";

const secret = "test-secret";

describe("session token", () => {
  it("round-trips a session id and name signed with the same secret", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toEqual({ sessionId, name: "Jamie Rivera" });
  });

  it("round-trips a name containing special characters", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "O'Brien & Co.", Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toEqual({ sessionId, name: "O'Brien & Co." });
  });

  it("rejects a token whose signature was tampered with", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", Date.now() + 1000);
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]}.deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", Date.now() + 1000);

    expect(verifySessionToken("other-secret", token)).toBeNull();
  });

  it("rejects an expired token", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", Date.now() - 1000);

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects a malformed token", () => {
    expect(verifySessionToken(secret, "not-a-real-token")).toBeNull();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- session.test.ts`
Expected: FAIL — `signSessionToken` still takes 3 arguments, `verifySessionToken` still returns a bare string.

- [ ] **Step 3: Update the implementation**

In `src/lib/auth/session.ts`, replace lines 8-48:

```ts
export interface Session {
  id: string;
  name: string;
}

export class AuthorizationError extends Error {
  constructor() {
    super("You are not authorized to use the call desk.");
    this.name = "AuthorizationError";
  }
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const aHash = createHash("sha256").update(a).digest();
  const bHash = createHash("sha256").update(b).digest();
  return timingSafeEqual(aHash, bHash);
}

export function signSessionToken(
  secret: string,
  sessionId: string,
  name: string,
  expiresAtMs: number,
): string {
  const encodedName = encodeURIComponent(name);
  const payload = `${sessionId}.${encodedName}.${expiresAtMs}`;
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${signature}`;
}

export function verifySessionToken(
  secret: string,
  token: string,
  now = Date.now(),
): { sessionId: string; name: string } | null {
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [sessionId, encodedName, expiresAtRaw, signature] = parts;
  const expiresAtMs = Number(expiresAtRaw);
  if (!sessionId || !encodedName || !signature || !Number.isFinite(expiresAtMs)) return null;

  const expectedSignature = createHmac("sha256", secret)
    .update(`${sessionId}.${encodedName}.${expiresAtRaw}`)
    .digest("hex");
  const expectedBuffer = Buffer.from(expectedSignature, "hex");
  const actualBuffer = Buffer.from(signature, "hex");
  if (expectedBuffer.length !== actualBuffer.length) return null;
  if (!timingSafeEqual(expectedBuffer, actualBuffer)) return null;
  if (expiresAtMs <= now) return null;

  let name: string;
  try {
    name = decodeURIComponent(encodedName);
  } catch {
    return null;
  }

  return { sessionId, name };
}
```

- [ ] **Step 4: Update the remaining session functions**

Replace lines 50-75 (the rest of the original file, `createSessionToken` through `requireSession`):

```ts
export function createSessionToken(name: string): { token: string; maxAgeSeconds: number } {
  const { authSessionSecret } = getAuthConfig();
  const sessionId = randomUUID();
  const expiresAtMs = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  return {
    token: signSessionToken(authSessionSecret, sessionId, name, expiresAtMs),
    maxAgeSeconds: SESSION_MAX_AGE_SECONDS,
  };
}

export async function getSession(): Promise<Session | null> {
  const { authSessionSecret } = getAuthConfig();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const verified = verifySessionToken(authSessionSecret, token);
  return verified ? { id: verified.sessionId, name: verified.name } : null;
}

export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) throw new AuthorizationError();
  return session;
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- session.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 6: Commit**

```bash
git add src/lib/auth/session.ts src/test/session.test.ts
git commit -m "Add volunteer name to the signed session token"
```

---

### Task 6: Login and sign-in form require a name

**Files:**
- Modify: `src/app/api/auth/login/route.ts`
- Modify: `src/components/password-form.tsx`
- Modify: `src/test/auth-login.test.ts`
- Modify: `src/test/password-form.test.tsx`

**Interfaces:**
- Consumes: `createSessionToken(name: string)` (Task 5).
- Produces: `POST /api/auth/login` now requires `{ password, name }`; `<PasswordForm>` posts `{ password, name }`.

- [ ] **Step 1: Update the failing login route tests**

Replace the full contents of `src/test/auth-login.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifySessionToken } from "@/lib/auth/session";

function loginRequest(body: unknown) {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    vi.stubEnv("DIALER_PASSWORD", "correct-horse-battery-staple");
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sets a signed session cookie carrying the volunteer's name", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "Jamie Rivera" }),
    );

    expect(response.status).toBe(200);
    const cookie = response.cookies.get("dialer_session");
    expect(cookie).toBeDefined();
    expect(verifySessionToken("test-session-secret", cookie!.value)).toEqual({
      sessionId: expect.any(String),
      name: "Jamie Rivera",
    });
  });

  it("trims whitespace from the submitted name", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "  Jamie Rivera  " }),
    );

    const cookie = response.cookies.get("dialer_session");
    expect(verifySessionToken("test-session-secret", cookie!.value)?.name).toBe("Jamie Rivera");
  });

  it("rejects an incorrect password without setting a cookie", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(
      loginRequest({ password: "wrong-password", name: "Jamie Rivera" }),
    );

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects a missing password", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(loginRequest({ name: "Jamie Rivera" }));

    expect(response.status).toBe(401);
  });

  it("rejects a missing name", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(loginRequest({ password: "correct-horse-battery-staple" }));

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects a blank name", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "   " }),
    );

    expect(response.status).toBe(401);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- auth-login.test.ts`
Expected: FAIL — the route doesn't yet validate or use `name`.

- [ ] **Step 3: Update the login route**

Replace the full contents of `src/app/api/auth/login/route.ts`:

```ts
import { NextResponse } from "next/server";
import { createSessionToken, SESSION_COOKIE_NAME, timingSafeStringEqual } from "@/lib/auth/session";
import { getAuthConfig } from "@/lib/config";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | { password?: unknown; name?: unknown }
    | null;
  const password = typeof body?.password === "string" ? body.password : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";

  const { dialerPassword } = getAuthConfig();
  if (!password || !timingSafeStringEqual(password, dialerPassword)) {
    return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
  }
  if (!name) {
    return NextResponse.json({ error: "Enter your name." }, { status: 401 });
  }

  const { token, maxAgeSeconds } = createSessionToken(name);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds,
  });
  return response;
}
```

- [ ] **Step 4: Run login route tests to verify they pass**

Run: `npm test -- auth-login.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Update the failing PasswordForm tests**

Replace the full contents of `src/test/password-form.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PasswordForm } from "@/components/password-form";

const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("PasswordForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    refresh.mockReset();
  });

  it("submits the name and password and refreshes the page on success", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Jamie Rivera");
    await user.type(screen.getByLabelText("Password"), "letmein");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ password: "letmein", name: "Jamie Rivera" }),
      }),
    );
  });

  it("shows an error and re-enables the form after a wrong password", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "Incorrect password." }, 401));
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Jamie Rivera");
    await user.type(screen.getByLabelText("Password"), "wrong");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Incorrect password.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("blocks submission of an empty name without calling fetch", async () => {
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Password"), "letmein");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByText("Enter your name.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("blocks submission of an empty password without calling fetch", async () => {
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Jamie Rivera");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByText("Enter the call desk password.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("prevents a second request while the first is pending", async () => {
    vi.mocked(fetch).mockReturnValue(new Promise<Response>(() => undefined));
    const user = userEvent.setup();
    render(<PasswordForm />);

    await user.type(screen.getByLabelText("Name"), "Jamie Rivera");
    await user.type(screen.getByLabelText("Password"), "letmein");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByRole("button", { name: "Signing in" })).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 6: Run PasswordForm tests to verify they fail**

Run: `npm test -- password-form.test.tsx`
Expected: FAIL — no "Name" field exists yet.

- [ ] **Step 7: Update PasswordForm**

Replace the full contents of `src/components/password-form.tsx`:

```tsx
"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export function PasswordForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    if (!name.trim()) {
      setError("Enter your name.");
      return;
    }
    if (!password) {
      setError("Enter the call desk password.");
      return;
    }

    setPending(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, name: name.trim() }),
      });

      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Incorrect password.");
      }

      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign-in failed. Try again.");
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="name">Name</label>
        <input
          id="name"
          name="name"
          type="text"
          autoComplete="name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
        />
      </div>
      <div className="field-group">
        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          aria-describedby={error ? "password-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setPassword(event.target.value);
            setError(null);
          }}
        />
        {error ? (
          <p id="password-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Signing in" : "Sign in"}
      </button>
    </form>
  );
}
```

- [ ] **Step 8: Run PasswordForm tests to verify they pass**

Run: `npm test -- password-form.test.tsx`
Expected: PASS (5 tests).

- [ ] **Step 9: Commit**

```bash
git add src/app/api/auth/login/route.ts src/components/password-form.tsx src/test/auth-login.test.ts src/test/password-form.test.tsx
git commit -m "Require a volunteer name at sign-in"
```

---

### Task 7: Calls domain — contactId-based creation

**Files:**
- Modify: `src/lib/calls/domain.ts`
- Modify: `src/lib/calls/service.ts`
- Modify: `src/lib/calls/supabase-repository.ts`
- Modify: `src/app/api/calls/route.ts`
- Modify: `src/lib/http-error.ts`
- Modify: `src/test/call-service.test.ts`

**Interfaces:**
- Consumes: `Session { id, name }` (Task 5), `reserve_call_session(p_user_id, p_volunteer_name, p_contact_id, p_idempotency_key)` RPC (Task 2).
- Produces: `CallSession { ...; volunteerName: string; contactId: string; ... }`, `createCallSession(input: { contactId: string; idempotencyKey: string; user: Session }, repository: CallRepository)`, `CallServiceErrorCode` including `"INVALID_CONTACT_ID"` and `"CONTACT_NOT_FOUND"` — consumed by Task 17's dialer rewrite (via `POST /api/calls` body shape).

- [ ] **Step 1: Update the failing service tests first**

In `src/test/call-service.test.ts`, replace lines 15-51 (the `baseSession` fixture and `MemoryRepository` class):

```ts
const contactId = "44444444-4444-4444-8444-444444444444";

const baseSession: CallSession = {
  id: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  volunteerName: "Jamie Rivera",
  contactId,
  destinationE164: "+14165550198",
  conferenceName: "call_11111111111141118111111111111111",
  status: "preparing",
  voicemailState: "not_requested",
  browserCallSid: null,
  recipientCallSid: null,
  connectedDurationSeconds: null,
  createdAt: "2026-08-18T12:00:00.000Z",
  answeredAt: null,
  endedAt: null,
};

class MemoryRepository implements CallRepository {
  sessions = new Map<string, CallSession>();
  idempotency = new Map<string, string>();
  reserveCount = 0;

  async reserve(input: ReserveCallInput): Promise<CallSession> {
    this.reserveCount += 1;
    const key = `${input.userId}:${input.idempotencyKey}`;
    const existingId = this.idempotency.get(key);
    if (existingId) return this.sessions.get(existingId)!;

    const session = {
      ...baseSession,
      userId: input.userId,
      volunteerName: input.volunteerName,
      contactId: input.contactId,
    };
    this.sessions.set(session.id, session);
    this.idempotency.set(key, session.id);
    return session;
  }
```

Then, replace the two tests at lines 108-137 (`"rejects a non-Canadian destination..."` and `"returns the existing reservation for a repeated idempotency key"`):

```ts
  it("rejects a malformed contact id before reserving an audit row", async () => {
    const repository = new MemoryRepository();

    await expect(
      createCallSession(
        {
          contactId: "not-a-uuid",
          idempotencyKey: "33333333-3333-4333-8333-333333333333",
          user: { id: baseSession.userId, name: "Jamie Rivera" },
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
    expect(repository.reserveCount).toBe(0);
  });

  it("returns the existing reservation for a repeated idempotency key", async () => {
    const repository = new MemoryRepository();
    const input = {
      contactId,
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      user: { id: baseSession.userId, name: "Jamie Rivera" },
    };

    const first = await createCallSession(input, repository);
    const second = await createCallSession(input, repository);

    expect(second.id).toBe(first.id);
    expect(repository.sessions.size).toBe(1);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- call-service.test.ts`
Expected: FAIL — `CallSession`/`ReserveCallInput` don't yet have `volunteerName`/`contactId`, `Session` has no `name`, `createCallSession` doesn't accept `contactId`.

- [ ] **Step 3: Update the domain type**

In `src/lib/calls/domain.ts`, replace lines 51-65:

```ts
export interface CallSession {
  id: string;
  userId: string;
  volunteerName: string;
  contactId: string;
  destinationE164: string;
  conferenceName: string;
  status: CallStatus;
  voicemailState: VoicemailState;
  browserCallSid: string | null;
  recipientCallSid: string | null;
  connectedDurationSeconds: number | null;
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
}
```

- [ ] **Step 4: Update the service**

In `src/lib/calls/service.ts`, replace lines 10-21:

```ts
export interface ReserveCallInput {
  userId: string;
  volunteerName: string;
  contactId: string;
  idempotencyKey: string;
}

export interface CreateCallInput {
  contactId: string;
  idempotencyKey: string;
  user: Session;
}
```

Replace lines 44-48:

```ts
export type CallServiceErrorCode =
  | "INVALID_CONTACT_ID"
  | "INVALID_IDEMPOTENCY_KEY"
  | "CALL_NOT_FOUND"
  | "CALL_NOT_READY";
```

Replace lines 60-82 (drop the `VOLUNTEER_LABEL` constant and the `normalizeCanadianNumber` import at line 8):

```ts
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createCallSession(
  input: CreateCallInput,
  repository: CallRepository,
): Promise<CallSession> {
  if (!UUID_PATTERN.test(input.contactId)) {
    throw new CallServiceError("INVALID_CONTACT_ID", "Choose a contact before calling.");
  }
  if (!UUID_PATTERN.test(input.idempotencyKey)) {
    throw new CallServiceError("INVALID_IDEMPOTENCY_KEY", "Refresh the page and try again.");
  }

  return repository.reserve({
    userId: input.user.id,
    volunteerName: input.user.name,
    contactId: input.contactId,
    idempotencyKey: input.idempotencyKey,
  });
}
```

Also delete the now-unused `import { normalizeCanadianNumber } from "@/lib/phone";` line at the top of the file.

- [ ] **Step 5: Update the Supabase repository**

In `src/lib/calls/supabase-repository.ts`, replace lines 5-37:

```ts
interface AuditRow {
  id: string;
  user_id: string;
  volunteer_name: string;
  contact_id: string;
  destination_e164: string;
  conference_name: string;
  status: CallStatus;
  voicemail_state: VoicemailState;
  browser_call_sid: string | null;
  recipient_call_sid: string | null;
  connected_duration_seconds: number | null;
  created_at: string;
  answered_at: string | null;
  ended_at: string | null;
}

function toSession(row: AuditRow): CallSession {
  return {
    id: row.id,
    userId: row.user_id,
    volunteerName: row.volunteer_name,
    contactId: row.contact_id,
    destinationE164: row.destination_e164,
    conferenceName: row.conference_name,
    status: row.status,
    voicemailState: row.voicemail_state,
    browserCallSid: row.browser_call_sid,
    recipientCallSid: row.recipient_call_sid,
    connectedDurationSeconds: row.connected_duration_seconds,
    createdAt: row.created_at,
    answeredAt: row.answered_at,
    endedAt: row.ended_at,
  };
}
```

Replace lines 47-57 (`reserve`):

```ts
  async reserve(input: ReserveCallInput): Promise<CallSession> {
    const { data, error } = await this.admin.rpc("reserve_call_session", {
      p_user_id: input.userId,
      p_volunteer_name: input.volunteerName,
      p_contact_id: input.contactId,
      p_idempotency_key: input.idempotencyKey,
    });
    const row = firstRow(data);
    if (error || !row) throw error || new Error("Call reservation returned no record");
    return toSession(row);
  }
```

- [ ] **Step 6: Update the calls API route**

Replace the full contents of `src/app/api/calls/route.ts`:

```ts
import { requireSession } from "@/lib/auth/session";
import { createCallSession } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createVoiceToken } from "@/lib/twilio/token";

export async function POST(request: Request) {
  try {
    const user = await requireSession();
    const body = (await request.json().catch(() => null)) as
      | { contactId?: unknown; idempotencyKey?: unknown }
      | null;
    const contactId = typeof body?.contactId === "string" ? body.contactId : "";
    const idempotencyKey = typeof body?.idempotencyKey === "string" ? body.idempotencyKey : "";
    const repository = new SupabaseCallRepository();
    const session = await createCallSession({ contactId, idempotencyKey, user }, repository);

    return Response.json(
      { call: publicCall(session), token: createVoiceToken(user.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 7: Add CONTACT_NOT_FOUND handling to safeErrorResponse**

In `src/lib/http-error.ts`, insert a new branch after line 19 (the `GLOBAL_CALL_LIMIT` branch, still inside the same `if` block):

```ts
    if (message.includes("CONTACT_NOT_FOUND")) {
      return Response.json({ error: "That contact is no longer available." }, { status: 404 });
    }
```

- [ ] **Step 8: Run tests to verify they pass**

Run: `npm test -- call-service.test.ts`
Expected: PASS (all 8 tests — the 6 unchanged tests plus the 2 rewritten ones).

- [ ] **Step 9: Typecheck the whole project**

Run: `npm run typecheck`
Expected: no errors (this surfaces any remaining `volunteerEmail`/`destination` references across the calls module).

- [ ] **Step 10: Commit**

```bash
git add src/lib/calls/domain.ts src/lib/calls/service.ts src/lib/calls/supabase-repository.ts src/app/api/calls/route.ts src/lib/http-error.ts src/test/call-service.test.ts
git commit -m "Create calls from a contactId instead of a raw destination"
```

---

### Task 8: Contacts domain + service

**Files:**
- Create: `src/lib/contacts/domain.ts`
- Create: `src/lib/contacts/service.ts`
- Create: `src/test/contacts-service.test.ts`

**Interfaces:**
- Produces: `CONTACT_OUTCOMES`, `ContactOutcome`, `isContactOutcome`, `Contact`, `ContactInteraction` (domain.ts); `ContactRepository`, `SupportLevelOption`, `SubmitInteractionInput`, `ContactServiceError`, `claimNextContact(volunteerName, repository)`, `submitInteraction(input, repository)`, `listSupportLevels(repository)` (service.ts) — consumed by Task 9 (repository implementation) and Task 13 (API routes).

- [ ] **Step 1: Write the domain module**

`src/lib/contacts/domain.ts`:

```ts
export const CONTACT_OUTCOMES = [
  "reached",
  "voicemail",
  "no_answer",
  "wrong_number",
  "do_not_call",
] as const;

export type ContactOutcome = (typeof CONTACT_OUTCOMES)[number];

export function isContactOutcome(value: string): value is ContactOutcome {
  return (CONTACT_OUTCOMES as readonly string[]).includes(value);
}

export interface Contact {
  id: string;
  qomonId: number;
  firstName: string;
  lastName: string;
  phoneE164: string;
  totalDonations: number;
  memberStatus: string | null;
  contacted: boolean;
  contactedAt: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
}

export interface ContactInteraction {
  id: string;
  contactId: string;
  callId: string | null;
  volunteerName: string;
  outcome: ContactOutcome;
  notes: string | null;
  supportLevel: string | null;
  createdAt: string;
}
```

- [ ] **Step 2: Write the failing service tests**

`src/test/contacts-service.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  claimNextContact,
  ContactServiceError,
  listSupportLevels,
  submitInteraction,
  type ContactRepository,
  type SupportLevelOption,
} from "@/lib/contacts/service";
import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";

const contactId = "44444444-4444-4444-8444-444444444444";

const baseContact: Contact = {
  id: contactId,
  qomonId: 555,
  firstName: "Alex",
  lastName: "Chen",
  phoneE164: "+14165550198",
  totalDonations: 120,
  memberStatus: "Member",
  contacted: true,
  contactedAt: "2026-08-18T12:00:00.000Z",
  claimedBy: "Jamie Rivera",
  claimedAt: "2026-08-18T12:00:00.000Z",
};

class FakeContactRepository implements ContactRepository {
  claimResult: Contact | null = baseContact;
  supportLevels: SupportLevelOption[] = [{ label: "Strong supporter", qomonOptionId: 9 }];
  inserted: Array<Parameters<ContactRepository["insertInteraction"]>[0]> = [];

  async claimNext(): Promise<Contact | null> {
    return this.claimResult;
  }

  async insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
  }): Promise<ContactInteraction> {
    this.inserted.push(input);
    return {
      id: "66666666-6666-4666-8666-666666666666",
      contactId: input.contactId,
      callId: input.callId,
      volunteerName: input.volunteerName,
      outcome: input.outcome,
      notes: input.notes,
      supportLevel: input.supportLevel,
      createdAt: "2026-08-18T12:05:00.000Z",
    };
  }

  async listActiveSupportLevels(): Promise<SupportLevelOption[]> {
    return this.supportLevels;
  }
}

describe("claimNextContact", () => {
  it("returns the repository's claimed contact", async () => {
    const repository = new FakeContactRepository();
    const result = await claimNextContact("Jamie Rivera", repository);
    expect(result).toEqual(baseContact);
  });

  it("returns null when no contact is available", async () => {
    const repository = new FakeContactRepository();
    repository.claimResult = null;
    const result = await claimNextContact("Jamie Rivera", repository);
    expect(result).toBeNull();
  });
});

describe("submitInteraction", () => {
  it("rejects a malformed contact id", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        { contactId: "not-a-uuid", volunteerName: "Jamie Rivera", outcome: "reached" },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
  });

  it("rejects an invalid outcome", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        { contactId, volunteerName: "Jamie Rivera", outcome: "not-a-real-outcome" },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_OUTCOME" });
  });

  it("rejects a support level that is not currently active", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          volunteerName: "Jamie Rivera",
          outcome: "reached",
          supportLevel: "Not a real level",
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_SUPPORT_LEVEL" });
  });

  it("inserts a trimmed interaction with a valid support level", async () => {
    const repository = new FakeContactRepository();
    const result = await submitInteraction(
      {
        contactId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        notes: "  Great chat  ",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
      },
      repository,
    );

    expect(repository.inserted).toEqual([
      {
        contactId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        notes: "Great chat",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
      },
    ]);
    expect(result.outcome).toBe("reached");
  });

  it("stores null notes and support level when omitted", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      { contactId, volunteerName: "Jamie Rivera", outcome: "no_answer" },
      repository,
    );

    expect(repository.inserted).toEqual([
      {
        contactId,
        volunteerName: "Jamie Rivera",
        outcome: "no_answer",
        notes: null,
        supportLevel: null,
        callId: null,
      },
    ]);
  });
});

describe("listSupportLevels", () => {
  it("returns the repository's active support levels", async () => {
    const repository = new FakeContactRepository();
    const result = await listSupportLevels(repository);
    expect(result).toEqual([{ label: "Strong supporter", qomonOptionId: 9 }]);
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm test -- contacts-service.test.ts`
Expected: FAIL — `@/lib/contacts/service` does not exist yet.

- [ ] **Step 4: Write the service module**

`src/lib/contacts/service.ts`:

```ts
import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import { isContactOutcome } from "@/lib/contacts/domain";

export interface SupportLevelOption {
  label: string;
  qomonOptionId: number;
}

export interface SubmitInteractionInput {
  contactId: string;
  volunteerName: string;
  outcome: string;
  notes?: string;
  supportLevel?: string;
  callId?: string;
}

export interface ContactRepository {
  claimNext(volunteerName: string): Promise<Contact | null>;
  insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
  }): Promise<ContactInteraction>;
  listActiveSupportLevels(): Promise<SupportLevelOption[]>;
}

export type ContactServiceErrorCode = "INVALID_OUTCOME" | "INVALID_SUPPORT_LEVEL" | "INVALID_CONTACT_ID";

export class ContactServiceError extends Error {
  constructor(
    public readonly code: ContactServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ContactServiceError";
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function claimNextContact(
  volunteerName: string,
  repository: ContactRepository,
): Promise<Contact | null> {
  return repository.claimNext(volunteerName);
}

export async function submitInteraction(
  input: SubmitInteractionInput,
  repository: ContactRepository,
): Promise<ContactInteraction> {
  if (!UUID_PATTERN.test(input.contactId)) {
    throw new ContactServiceError("INVALID_CONTACT_ID", "That contact could not be found.");
  }
  if (!isContactOutcome(input.outcome)) {
    throw new ContactServiceError("INVALID_OUTCOME", "Choose a call outcome before submitting.");
  }

  let supportLevel: string | null = null;
  if (input.supportLevel) {
    const activeLevels = await repository.listActiveSupportLevels();
    const match = activeLevels.find((level) => level.label === input.supportLevel);
    if (!match) {
      throw new ContactServiceError(
        "INVALID_SUPPORT_LEVEL",
        "That support level is no longer available.",
      );
    }
    supportLevel = match.label;
  }

  return repository.insertInteraction({
    contactId: input.contactId,
    volunteerName: input.volunteerName,
    outcome: input.outcome,
    notes: input.notes?.trim() || null,
    supportLevel,
    callId: input.callId || null,
  });
}

export async function listSupportLevels(repository: ContactRepository): Promise<SupportLevelOption[]> {
  return repository.listActiveSupportLevels();
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- contacts-service.test.ts`
Expected: PASS (10 tests).

- [ ] **Step 6: Commit**

```bash
git add src/lib/contacts/domain.ts src/lib/contacts/service.ts src/test/contacts-service.test.ts
git commit -m "Add contacts domain and service module"
```

---

### Task 9: Contacts repository + Next Contact / support-levels routes

**Files:**
- Create: `src/lib/contacts/supabase-repository.ts`
- Create: `src/app/api/contacts/next/route.ts`
- Create: `src/app/api/contacts/support-levels/route.ts`
- Modify: `src/lib/http-error.ts`

**Interfaces:**
- Consumes: `ContactRepository`, `claimNextContact`, `listSupportLevels`, `ContactServiceError` (Task 8); `claim_next_contact` RPC (Task 1).
- Produces: `SupabaseContactRepository`, `publicContact(contact: Contact)` returning `{ id, firstName, lastName, totalDonations, memberStatus }`; `POST /api/contacts/next` returning `{ contact }` or `{ available: false }`; `GET /api/contacts/support-levels` returning `{ labels: string[] }` — consumed by Task 13 (interactions route) and Task 17 (dialer UI).

- [ ] **Step 1: Write the repository**

`src/lib/contacts/supabase-repository.ts`:

```ts
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import type { ContactRepository, SupportLevelOption } from "@/lib/contacts/service";

interface ContactRow {
  id: string;
  qomon_id: number;
  first_name: string;
  last_name: string;
  phone_e164: string;
  total_donations: number;
  member_status: string | null;
  contacted: boolean;
  contacted_at: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
}

interface InteractionRow {
  id: string;
  contact_id: string;
  call_id: string | null;
  volunteer_name: string;
  outcome: ContactOutcome;
  notes: string | null;
  support_level: string | null;
  created_at: string;
}

interface SupportLevelRow {
  label: string;
  qomon_option_id: number;
}

function toContact(row: ContactRow): Contact {
  return {
    id: row.id,
    qomonId: row.qomon_id,
    firstName: row.first_name,
    lastName: row.last_name,
    phoneE164: row.phone_e164,
    totalDonations: row.total_donations,
    memberStatus: row.member_status,
    contacted: row.contacted,
    contactedAt: row.contacted_at,
    claimedBy: row.claimed_by,
    claimedAt: row.claimed_at,
  };
}

function toInteraction(row: InteractionRow): ContactInteraction {
  return {
    id: row.id,
    contactId: row.contact_id,
    callId: row.call_id,
    volunteerName: row.volunteer_name,
    outcome: row.outcome,
    notes: row.notes,
    supportLevel: row.support_level,
    createdAt: row.created_at,
  };
}

function firstRow<T>(value: unknown): T | null {
  if (Array.isArray(value)) return (value[0] as T | undefined) || null;
  return (value as T | null) || null;
}

export class SupabaseContactRepository implements ContactRepository {
  private readonly admin = createAdminSupabaseClient();

  async claimNext(volunteerName: string): Promise<Contact | null> {
    const { data, error } = await this.admin.rpc("claim_next_contact", {
      p_volunteer_name: volunteerName,
    });
    if (error) throw error;
    const row = firstRow<ContactRow>(data);
    return row ? toContact(row) : null;
  }

  async insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
  }): Promise<ContactInteraction> {
    const { data, error } = await this.admin
      .from("contact_interactions")
      .insert({
        contact_id: input.contactId,
        call_id: input.callId,
        volunteer_name: input.volunteerName,
        outcome: input.outcome,
        notes: input.notes,
        support_level: input.supportLevel,
      })
      .select("*")
      .single();
    if (error || !data) throw error || new Error("Interaction insert returned no record");
    return toInteraction(data as InteractionRow);
  }

  async listActiveSupportLevels(): Promise<SupportLevelOption[]> {
    const { data, error } = await this.admin
      .from("qomon_support_levels")
      .select("label, qomon_option_id")
      .eq("is_active", true)
      .order("label");
    if (error) throw error;
    return ((data || []) as SupportLevelRow[]).map((row) => ({
      label: row.label,
      qomonOptionId: row.qomon_option_id,
    }));
  }
}

export function publicContact(contact: Contact) {
  return {
    id: contact.id,
    firstName: contact.firstName,
    lastName: contact.lastName,
    totalDonations: contact.totalDonations,
    memberStatus: contact.memberStatus,
  };
}
```

- [ ] **Step 2: Add ContactServiceError handling to safeErrorResponse**

In `src/lib/http-error.ts`, add the import and a new branch. Add to the imports at the top:

```ts
import { ContactServiceError } from "@/lib/contacts/service";
```

Insert immediately after the existing `CallServiceError` branch (after line 11, before the generic `if (error && typeof error === "object" ...)` block):

```ts
  if (error instanceof ContactServiceError) {
    return Response.json({ error: error.message }, { status: 400 });
  }
```

- [ ] **Step 3: Write the Next Contact route**

`src/app/api/contacts/next/route.ts`:

```ts
import { requireSession } from "@/lib/auth/session";
import { claimNextContact } from "@/lib/contacts/service";
import { publicContact, SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST() {
  try {
    const user = await requireSession();
    const contact = await claimNextContact(user.name, new SupabaseContactRepository());
    if (!contact) {
      return Response.json({ available: false }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(
      { contact: publicContact(contact) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 4: Write the support-levels route**

`src/app/api/contacts/support-levels/route.ts`:

```ts
import { requireSession } from "@/lib/auth/session";
import { listSupportLevels } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function GET() {
  try {
    await requireSession();
    const options = await listSupportLevels(new SupabaseContactRepository());
    return Response.json(
      { labels: options.map((option) => option.label) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/lib/contacts/supabase-repository.ts src/app/api/contacts/next/route.ts src/app/api/contacts/support-levels/route.ts src/lib/http-error.ts
git commit -m "Add contacts repository and the Next Contact / support-levels routes"
```

---

### Task 10: Qomon and cron config

**Files:**
- Modify: `src/lib/config.ts`
- Modify: `.env.example`

**Interfaces:**
- Produces: `getQomonConfig(): { qomonApiKey: string; qomonApiBaseUrl: string }`, `getCronConfig(): { cronSecret: string }` — consumed by Task 11 (`createQomonClient`) and Task 13 (`/api/qomon/sync` auth check).

- [ ] **Step 1: Add the config functions**

In `src/lib/config.ts`, add after the `ServerConfig` interface (after line 22):

```ts
export interface QomonConfig {
  qomonApiKey: string;
  qomonApiBaseUrl: string;
}

export interface CronConfig {
  cronSecret: string;
}
```

Add at the end of the file, after `getServerConfig()`:

```ts

export function getQomonConfig(): QomonConfig {
  return {
    qomonApiKey: requireEnv("QOMON_API_KEY"),
    qomonApiBaseUrl: process.env.QOMON_API_BASE_URL?.trim() || "https://incoming.qomon.app",
  };
}

export function getCronConfig(): CronConfig {
  return {
    cronSecret: requireEnv("CRON_SECRET"),
  };
}
```

- [ ] **Step 2: Document the new env vars**

Append to `.env.example`:

```
# Qomon API — used to sync call outcomes and support-level updates.
QOMON_API_KEY=replace_me
QOMON_API_BASE_URL=https://incoming.qomon.app

# Shared secret Vercel Cron sends as "Authorization: Bearer <value>" when
# triggering /api/qomon/sync.
CRON_SECRET=replace_me
```

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/lib/config.ts .env.example
git commit -m "Add Qomon API and cron secret config"
```

---

### Task 11: Qomon HTTP client

**Files:**
- Create: `src/lib/qomon/client.ts`
- Create: `src/test/qomon-client.test.ts`

**Interfaces:**
- Consumes: `getQomonConfig()` (Task 10).
- Produces: `QomonClient` interface, `QomonLogInteractionInput`, `QomonSupportLevelOption`, `QomonApiError { status: number }`, `QomonHttpClient`, `createQomonClient(): QomonClient` — consumed by Task 12 (`sync.ts`) and Task 13 (both routes).

- [ ] **Step 1: Write the failing tests**

`src/test/qomon-client.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QomonHttpClient } from "@/lib/qomon/client";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

describe("QomonHttpClient", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("logs an interaction with the outcome, comments, and tag", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ id: 1 }, 201));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await client.logInteraction(555, {
      outcome: "reached",
      notes: "Great chat",
      volunteerName: "Jamie",
      occurredAt: new Date("2026-08-18T12:00:00.000Z"),
      tagId: 42,
    });

    expect(fetch).toHaveBeenCalledWith(
      "https://incoming.qomon.app/v1/contacts/555/interactions",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer key-123" }),
        body: JSON.stringify({
          type: "call",
          sub_type: "outgoing",
          date_of_event: "2026-08-18T12:00:00.000Z",
          title: "reached",
          comments: "Volunteer: Jamie\n\nGreat chat",
          tags: [{ id: 42 }],
        }),
      }),
    );
  });

  it("throws a QomonApiError with the response status on failure", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "nope" }, 500));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await expect(
      client.logInteraction(555, {
        outcome: "reached",
        notes: null,
        volunteerName: "Jamie",
        occurredAt: new Date(),
        tagId: 42,
      }),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("PATCHes the contact's status field to update support level", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ id: 555 }));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await client.updateSupportLevel(555, 9);

    expect(fetch).toHaveBeenCalledWith(
      "https://incoming.qomon.app/contacts/555",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ status: [{ id: 9 }] }),
      }),
    );
  });

  it("reuses an existing tag id instead of creating a duplicate", async () => {
    vi.mocked(fetch).mockResolvedValue(json([{ id: 7, name: "contacted" }]));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    const tag = await client.findOrCreateTag("contacted");

    expect(tag).toEqual({ id: 7 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("creates a tag when no existing tag matches the label", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json([{ id: 7, name: "left voicemail" }]))
      .mockResolvedValueOnce(json({ id: 9, name: "contacted" }, 201));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    const tag = await client.findOrCreateTag("contacted");

    expect(tag).toEqual({ id: 9 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- qomon-client.test.ts`
Expected: FAIL — `@/lib/qomon/client` does not exist yet.

- [ ] **Step 3: Write the client**

`src/lib/qomon/client.ts`:

```ts
import { getQomonConfig } from "@/lib/config";

export interface QomonLogInteractionInput {
  outcome: string;
  notes: string | null;
  volunteerName: string;
  occurredAt: Date;
  tagId: number;
}

export interface QomonSupportLevelOption {
  id: number;
  label: string;
}

export interface QomonClient {
  logInteraction(qomonContactId: number, input: QomonLogInteractionInput): Promise<void>;
  updateSupportLevel(qomonContactId: number, qomonOptionId: number): Promise<void>;
  listSupportLevels(): Promise<QomonSupportLevelOption[]>;
  findOrCreateTag(label: string): Promise<{ id: number }>;
}

export class QomonApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "QomonApiError";
  }
}

interface QomonHttpClientOptions {
  apiKey: string;
  baseUrl: string;
}

export class QomonHttpClient implements QomonClient {
  constructor(private readonly options: QomonHttpClientOptions) {}

  private async request(path: string, init: RequestInit): Promise<unknown> {
    const response = await fetch(`${this.options.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        "Content-Type": "application/json",
        ...init.headers,
      },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new QomonApiError(
        `Qomon request to ${path} failed: ${body || response.statusText}`,
        response.status,
      );
    }
    if (response.status === 204) return null;
    return response.json().catch(() => null);
  }

  async logInteraction(qomonContactId: number, input: QomonLogInteractionInput): Promise<void> {
    await this.request(`/v1/contacts/${qomonContactId}/interactions`, {
      method: "POST",
      body: JSON.stringify({
        type: "call",
        sub_type: "outgoing",
        date_of_event: input.occurredAt.toISOString(),
        title: input.outcome,
        comments: `Volunteer: ${input.volunteerName}\n\n${input.notes || ""}`.trim(),
        tags: [{ id: input.tagId }],
      }),
    });
  }

  async updateSupportLevel(qomonContactId: number, qomonOptionId: number): Promise<void> {
    // Body shape follows Qomon's contact-write schema documented for the
    // upsert endpoint; the by-ID PATCH endpoint's own schema page wasn't
    // fetched in detail during design — verify against a live account
    // before first production use (spec §13).
    await this.request(`/contacts/${qomonContactId}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: [{ id: qomonOptionId }],
      }),
    });
  }

  async listSupportLevels(): Promise<QomonSupportLevelOption[]> {
    const data = (await this.request("/v1/forms/type/level_of_support", { method: "GET" })) as
      | { id: number; label: string }[]
      | null;
    return data || [];
  }

  async findOrCreateTag(label: string): Promise<{ id: number }> {
    // Exact path/shape for list/create interaction tags wasn't confirmed
    // against Qomon's live docs during design — verify before first
    // production use (spec §13).
    const existing = (await this.request("/v1/interactions/tags", { method: "GET" })) as
      | { id: number; name: string }[]
      | null;
    const match = (existing || []).find((tag) => tag.name === label);
    if (match) return { id: match.id };

    const created = (await this.request("/v1/interactions/tags", {
      method: "POST",
      body: JSON.stringify({ name: label }),
    })) as { id: number };
    return { id: created.id };
  }
}

export function createQomonClient(): QomonClient {
  const { qomonApiKey, qomonApiBaseUrl } = getQomonConfig();
  return new QomonHttpClient({ apiKey: qomonApiKey, baseUrl: qomonApiBaseUrl });
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- qomon-client.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/qomon/client.ts src/test/qomon-client.test.ts
git commit -m "Add Qomon HTTP client"
```

---

### Task 12: Qomon sync orchestration + repository

**Files:**
- Create: `src/lib/qomon/sync.ts`
- Create: `src/lib/qomon/supabase-sync-repository.ts`
- Create: `src/test/qomon-sync.test.ts`

**Interfaces:**
- Consumes: `ContactInteraction` (Task 8), `QomonClient`, `QomonApiError`, `QomonSupportLevelOption` (Task 11).
- Produces: `OUTCOME_TAG_LABELS`, `SyncTargets { interaction: boolean; supportLevel: boolean }`, `TagCache`, `QomonSyncLogWriter`, `syncInteractionToQomon(interaction, qomonContactId, targets, client, tagCache, supportLevelOptionId, log)` (sync.ts); `SupabaseQomonSyncRepository` implementing both `TagCache` and `QomonSyncLogWriter`, plus `getQomonContactId`, `getSupportLevelOptionId`, `listUnsyncedInteractions`, `refreshSupportLevels` — consumed by Task 13 (both routes).

- [ ] **Step 1: Write the failing orchestration tests**

`src/test/qomon-sync.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { syncInteractionToQomon, type QomonSyncLogWriter, type TagCache } from "@/lib/qomon/sync";
import type { QomonClient } from "@/lib/qomon/client";
import type { ContactInteraction } from "@/lib/contacts/domain";

const baseInteraction: ContactInteraction = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  contactId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  callId: null,
  volunteerName: "Jamie",
  outcome: "reached",
  notes: "Great chat",
  supportLevel: "Strong supporter",
  createdAt: "2026-08-18T12:00:00.000Z",
};

class FakeTagCache implements TagCache {
  calls: string[] = [];
  async getTagId(label: string): Promise<number> {
    this.calls.push(label);
    return 42;
  }
}

class FakeLog implements QomonSyncLogWriter {
  attempts: Array<{ target: string; success: boolean }> = [];
  async recordAttempt(input: { target: string; success: boolean }): Promise<void> {
    this.attempts.push(input);
  }
}

class FakeQomonClient implements QomonClient {
  interactionLogged = false;
  supportLevelUpdated = false;
  failInteraction = false;

  async logInteraction(): Promise<void> {
    if (this.failInteraction) throw new Error("boom");
    this.interactionLogged = true;
  }
  async updateSupportLevel(): Promise<void> {
    this.supportLevelUpdated = true;
  }
  async listSupportLevels() {
    return [];
  }
  async findOrCreateTag() {
    return { id: 1 };
  }
}

describe("syncInteractionToQomon", () => {
  it("logs the interaction and updates support level when both targets are requested", async () => {
    const client = new FakeQomonClient();
    const tagCache = new FakeTagCache();
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: true },
      client,
      tagCache,
      7,
      log,
    );

    expect(tagCache.calls).toEqual(["contacted"]);
    expect(client.interactionLogged).toBe(true);
    expect(client.supportLevelUpdated).toBe(true);
    expect(log.attempts).toEqual([
      { target: "interaction", success: true },
      { target: "support_level", success: true },
    ]);
  });

  it("skips the support level call when its target is not requested", async () => {
    const client = new FakeQomonClient();
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      7,
      log,
    );

    expect(client.supportLevelUpdated).toBe(false);
    expect(log.attempts).toEqual([{ target: "interaction", success: true }]);
  });

  it("records a failed attempt without throwing when Qomon rejects the interaction", async () => {
    const client = new FakeQomonClient();
    client.failInteraction = true;
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      log,
    );

    expect(log.attempts).toEqual([{ target: "interaction", success: false }]);
  });

  it("never calls updateSupportLevel when no option id is resolved, even if requested", async () => {
    const client = new FakeQomonClient();
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: false, supportLevel: true },
      client,
      new FakeTagCache(),
      null,
      log,
    );

    expect(client.supportLevelUpdated).toBe(false);
    expect(log.attempts).toEqual([]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- qomon-sync.test.ts`
Expected: FAIL — `@/lib/qomon/sync` does not exist yet.

- [ ] **Step 3: Write the orchestration module**

`src/lib/qomon/sync.ts`:

```ts
import type { ContactInteraction } from "@/lib/contacts/domain";
import { QomonApiError, type QomonClient } from "@/lib/qomon/client";

export const OUTCOME_TAG_LABELS: Record<ContactInteraction["outcome"], string> = {
  reached: "contacted",
  voicemail: "left voicemail",
  no_answer: "contacted - no response",
  wrong_number: "wrong number",
  do_not_call: "do not call",
};

export interface SyncTargets {
  interaction: boolean;
  supportLevel: boolean;
}

export interface QomonSyncLogWriter {
  recordAttempt(input: {
    contactInteractionId: string;
    target: "interaction" | "support_level";
    success: boolean;
    httpStatus: number | null;
    errorMessage: string | null;
  }): Promise<void>;
}

export interface TagCache {
  getTagId(label: string): Promise<number>;
}

export async function syncInteractionToQomon(
  interaction: ContactInteraction,
  qomonContactId: number,
  targets: SyncTargets,
  client: QomonClient,
  tagCache: TagCache,
  supportLevelOptionId: number | null,
  log: QomonSyncLogWriter,
): Promise<void> {
  if (targets.interaction) {
    try {
      const tagId = await tagCache.getTagId(OUTCOME_TAG_LABELS[interaction.outcome]);
      await client.logInteraction(qomonContactId, {
        outcome: interaction.outcome,
        notes: interaction.notes,
        volunteerName: interaction.volunteerName,
        occurredAt: new Date(interaction.createdAt),
        tagId,
      });
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "interaction",
        success: true,
        httpStatus: null,
        errorMessage: null,
      });
    } catch (error) {
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "interaction",
        success: false,
        httpStatus: error instanceof QomonApiError ? error.status : null,
        errorMessage: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  if (targets.supportLevel && supportLevelOptionId !== null) {
    try {
      await client.updateSupportLevel(qomonContactId, supportLevelOptionId);
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "support_level",
        success: true,
        httpStatus: null,
        errorMessage: null,
      });
    } catch (error) {
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "support_level",
        success: false,
        httpStatus: error instanceof QomonApiError ? error.status : null,
        errorMessage: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }
}
```

- [ ] **Step 4: Run orchestration tests to verify they pass**

Run: `npm test -- qomon-sync.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Write the Supabase-backed repository**

`src/lib/qomon/supabase-sync-repository.ts`:

```ts
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import type { QomonClient, QomonSupportLevelOption } from "@/lib/qomon/client";
import type { QomonSyncLogWriter, TagCache } from "@/lib/qomon/sync";

interface InteractionRow {
  id: string;
  contact_id: string;
  call_id: string | null;
  volunteer_name: string;
  outcome: ContactOutcome;
  notes: string | null;
  support_level: string | null;
  created_at: string;
}

function toInteraction(row: InteractionRow): ContactInteraction {
  return {
    id: row.id,
    contactId: row.contact_id,
    callId: row.call_id,
    volunteerName: row.volunteer_name,
    outcome: row.outcome,
    notes: row.notes,
    supportLevel: row.support_level,
    createdAt: row.created_at,
  };
}

export interface UnsyncedInteraction {
  interaction: ContactInteraction;
  needsInteractionSync: boolean;
  needsSupportLevelSync: boolean;
}

export class SupabaseQomonSyncRepository implements TagCache, QomonSyncLogWriter {
  private readonly admin = createAdminSupabaseClient();

  constructor(private readonly qomonClient: QomonClient) {}

  async getTagId(label: string): Promise<number> {
    const { data, error } = await this.admin
      .from("qomon_interaction_tags")
      .select("qomon_tag_id")
      .eq("label", label)
      .maybeSingle();
    if (error) throw error;
    if (data) return data.qomon_tag_id as number;

    const created = await this.qomonClient.findOrCreateTag(label);
    const { error: upsertError } = await this.admin
      .from("qomon_interaction_tags")
      .upsert({ label, qomon_tag_id: created.id }, { onConflict: "label" });
    if (upsertError) throw upsertError;
    return created.id;
  }

  async recordAttempt(input: {
    contactInteractionId: string;
    target: "interaction" | "support_level";
    success: boolean;
    httpStatus: number | null;
    errorMessage: string | null;
  }): Promise<void> {
    const { error } = await this.admin.from("qomon_sync_log").insert({
      contact_interaction_id: input.contactInteractionId,
      target: input.target,
      success: input.success,
      http_status: input.httpStatus,
      error_message: input.errorMessage,
    });
    if (error) throw error;
  }

  async getQomonContactId(contactId: string): Promise<number | null> {
    const { data, error } = await this.admin
      .from("contacts")
      .select("qomon_id")
      .eq("id", contactId)
      .maybeSingle();
    if (error) throw error;
    return data ? (data.qomon_id as number) : null;
  }

  async getSupportLevelOptionId(label: string): Promise<number | null> {
    const { data, error } = await this.admin
      .from("qomon_support_levels")
      .select("qomon_option_id")
      .eq("label", label)
      .maybeSingle();
    if (error) throw error;
    return data ? (data.qomon_option_id as number) : null;
  }

  async listUnsyncedInteractions(): Promise<UnsyncedInteraction[]> {
    const { data, error } = await this.admin.from("contact_interactions").select("*");
    if (error) throw error;

    const { data: logRows, error: logError } = await this.admin
      .from("qomon_sync_log")
      .select("contact_interaction_id, target")
      .eq("success", true);
    if (logError) throw logError;

    const succeeded = new Set(
      (logRows || []).map((row) => `${row.contact_interaction_id}:${row.target}`),
    );

    return ((data || []) as InteractionRow[])
      .map((row) => {
        const interaction = toInteraction(row);
        const needsInteractionSync = !succeeded.has(`${interaction.id}:interaction`);
        const needsSupportLevelSync =
          interaction.supportLevel !== null && !succeeded.has(`${interaction.id}:support_level`);
        return { interaction, needsInteractionSync, needsSupportLevelSync };
      })
      .filter((entry) => entry.needsInteractionSync || entry.needsSupportLevelSync);
  }

  async refreshSupportLevels(levels: QomonSupportLevelOption[]): Promise<void> {
    const seenIds = levels.map((level) => level.id);
    for (const level of levels) {
      const { error } = await this.admin.from("qomon_support_levels").upsert(
        {
          qomon_option_id: level.id,
          label: level.label,
          is_active: true,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "qomon_option_id" },
      );
      if (error) throw error;
    }
    if (seenIds.length > 0) {
      const { error } = await this.admin
        .from("qomon_support_levels")
        .update({ is_active: false })
        .not("qomon_option_id", "in", `(${seenIds.join(",")})`);
      if (error) throw error;
    }
  }
}
```

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/lib/qomon/sync.ts src/lib/qomon/supabase-sync-repository.ts src/test/qomon-sync.test.ts
git commit -m "Add Qomon sync orchestration and Supabase-backed repository"
```

---

### Task 13: Interaction submission route + cron retry route + Vercel Cron schedule

**Files:**
- Create: `src/app/api/contacts/[id]/interactions/route.ts`
- Create: `src/app/api/qomon/sync/route.ts`
- Create: `vercel.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: `submitInteraction`, `SupabaseContactRepository` (Task 8, 9); `createQomonClient` (Task 11); `syncInteractionToQomon`, `SupabaseQomonSyncRepository` (Task 12); `getCronConfig` (Task 10).
- Produces: `POST /api/contacts/:id/interactions`, `POST /api/qomon/sync` — consumed by Task 17's dialer UI (the interactions route) and by Vercel's scheduler (the cron route, via `vercel.ts`).

- [ ] **Step 1: Write the interaction submission route**

`src/app/api/contacts/[id]/interactions/route.ts`:

```ts
import { requireSession } from "@/lib/auth/session";
import { submitInteraction } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createQomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireSession();
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as
      | { outcome?: unknown; notes?: unknown; supportLevel?: unknown; callId?: unknown }
      | null;

    const interaction = await submitInteraction(
      {
        contactId: id,
        volunteerName: user.name,
        outcome: typeof body?.outcome === "string" ? body.outcome : "",
        notes: typeof body?.notes === "string" ? body.notes : undefined,
        supportLevel: typeof body?.supportLevel === "string" ? body.supportLevel : undefined,
        callId: typeof body?.callId === "string" ? body.callId : undefined,
      },
      new SupabaseContactRepository(),
    );

    const client = createQomonClient();
    const syncRepository = new SupabaseQomonSyncRepository(client);
    const qomonContactId = await syncRepository.getQomonContactId(interaction.contactId);
    if (qomonContactId !== null) {
      const supportLevelOptionId = interaction.supportLevel
        ? await syncRepository.getSupportLevelOptionId(interaction.supportLevel)
        : null;
      await syncInteractionToQomon(
        interaction,
        qomonContactId,
        { interaction: true, supportLevel: interaction.supportLevel !== null },
        client,
        syncRepository,
        supportLevelOptionId,
        syncRepository,
      );
    }

    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 2: Write the cron retry route**

`src/app/api/qomon/sync/route.ts`:

```ts
import { getCronConfig } from "@/lib/config";
import { createQomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

export async function POST(request: Request) {
  const { cronSecret } = getCronConfig();
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const client = createQomonClient();
  const syncRepository = new SupabaseQomonSyncRepository(client);
  const pending = await syncRepository.listUnsyncedInteractions();

  for (const entry of pending) {
    const qomonContactId = await syncRepository.getQomonContactId(entry.interaction.contactId);
    if (qomonContactId === null) continue;
    const supportLevelOptionId = entry.interaction.supportLevel
      ? await syncRepository.getSupportLevelOptionId(entry.interaction.supportLevel)
      : null;
    await syncInteractionToQomon(
      entry.interaction,
      qomonContactId,
      { interaction: entry.needsInteractionSync, supportLevel: entry.needsSupportLevelSync },
      client,
      syncRepository,
      supportLevelOptionId,
      syncRepository,
    );
  }

  const levels = await client.listSupportLevels();
  await syncRepository.refreshSupportLevels(levels);

  return Response.json({ retried: pending.length }, { headers: { "Cache-Control": "no-store" } });
}
```

- [ ] **Step 3: Add the Vercel Cron schedule**

Run: `npm install @vercel/config`

Create `vercel.ts`:

```ts
import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  crons: [{ path: "/api/qomon/sync", schedule: "*/5 * * * *" }],
};
```

- [ ] **Step 4: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/contacts/[id]/interactions/route.ts src/app/api/qomon/sync/route.ts vercel.ts package.json package-lock.json
git commit -m "Wire feedback submission to Qomon sync, with a cron retry endpoint"
```

---

### Task 14: Call script content + component

**Files:**
- Create: `src/lib/call-script.ts`
- Create: `src/components/call-script.tsx`

**Interfaces:**
- Produces: `CALL_SCRIPT: string`, `<CallScript />` — consumed by Task 15 (`ContactCard`) and Task 17 (dialer, in-call phase).

- [ ] **Step 1: Write the script content**

`src/lib/call-script.ts`:

```ts
export const CALL_SCRIPT = `Hi, this is {your name} calling on behalf of the campaign — is this {first name}?

Thanks for taking a moment. I'm reaching out to past supporters to say thank you and to see how you're feeling about the campaign heading into this stretch.

If they're supportive: Thank them, ask if they have any questions, and let them know a volunteer may follow up.

If they're undecided: Ask what's on their mind and note it — no need to argue, just listen.

If they ask to stop being contacted: Confirm you'll mark them as do-not-call and thank them for their time either way.

Wrap up: Thank them for their time before hanging up, whatever the outcome.`;
```

- [ ] **Step 2: Write the component**

`src/components/call-script.tsx`:

```tsx
import { CALL_SCRIPT } from "@/lib/call-script";

export function CallScript() {
  return (
    <details className="call-script">
      <summary>Call script</summary>
      <p>{CALL_SCRIPT}</p>
    </details>
  );
}
```

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/lib/call-script.ts src/components/call-script.tsx
git commit -m "Add the static call script reminder"
```

---

### Task 15: Contact review card

**Files:**
- Create: `src/components/contact-card.tsx`
- Create: `src/test/contact-card.test.tsx`

**Interfaces:**
- Consumes: `<CallScript />` (Task 14).
- Produces: `PublicContact { id: string; firstName: string; lastName: string; totalDonations: number; memberStatus: string | null }`, `<ContactCard contact disabled onCall />` — consumed by Task 17 (dialer, `reviewing` phase).

- [ ] **Step 1: Write the failing test**

`src/test/contact-card.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ContactCard } from "@/components/contact-card";

const contact = {
  id: "44444444-4444-4444-8444-444444444444",
  firstName: "Alex",
  lastName: "Chen",
  totalDonations: 125.5,
  memberStatus: "Member",
};

describe("ContactCard", () => {
  it("shows the contact's name, donations, and status without any phone number", () => {
    render(<ContactCard contact={contact} disabled={false} onCall={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();
    expect(screen.getByText("$125.50")).toBeInTheDocument();
    expect(screen.getByText("Member")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\+1\d{10}/);
  });

  it("shows a fallback when member status is unknown", () => {
    render(
      <ContactCard
        contact={{ ...contact, memberStatus: null }}
        disabled={false}
        onCall={vi.fn()}
      />,
    );

    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });

  it("calls onCall when the Call button is clicked", async () => {
    const onCall = vi.fn();
    const user = userEvent.setup();
    render(<ContactCard contact={contact} disabled={false} onCall={onCall} />);

    await user.click(screen.getByRole("button", { name: "Call" }));

    expect(onCall).toHaveBeenCalledOnce();
  });

  it("disables the Call button while starting", () => {
    render(<ContactCard contact={contact} disabled onCall={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Call" })).toBeDisabled();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- contact-card.test.tsx`
Expected: FAIL — `@/components/contact-card` does not exist yet.

- [ ] **Step 3: Write the component**

`src/components/contact-card.tsx`:

```tsx
import { CallScript } from "@/components/call-script";

export interface PublicContact {
  id: string;
  firstName: string;
  lastName: string;
  totalDonations: number;
  memberStatus: string | null;
}

interface ContactCardProps {
  contact: PublicContact;
  disabled: boolean;
  onCall: () => void;
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(amount);
}

export function ContactCard({ contact, disabled, onCall }: ContactCardProps) {
  return (
    <div className="contact-card">
      <p className="eyebrow">Next contact</p>
      <h2>
        {contact.firstName} {contact.lastName}
      </h2>
      <dl className="contact-card-details">
        <div>
          <dt>Total donations</dt>
          <dd>{formatCurrency(contact.totalDonations)}</dd>
        </div>
        <div>
          <dt>Member status</dt>
          <dd>{contact.memberStatus || "Unknown"}</dd>
        </div>
      </dl>
      <CallScript />
      <button
        className="button button--primary button--call"
        type="button"
        disabled={disabled}
        onClick={onCall}
      >
        Call
      </button>
    </div>
  );
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- contact-card.test.tsx`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/components/contact-card.tsx src/test/contact-card.test.tsx
git commit -m "Add the contact review card"
```

---

### Task 16: Feedback form

**Files:**
- Create: `src/components/feedback-form.tsx`
- Create: `src/test/feedback-form.test.tsx`

**Interfaces:**
- Produces: `<FeedbackForm onSubmit={(input: { outcome: string; notes: string; supportLevel: string }) => Promise<void>} />` — consumed by Task 17 (dialer, `feedback` phase).

- [ ] **Step 1: Write the failing tests**

`src/test/feedback-form.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FeedbackForm } from "@/components/feedback-form";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

describe("FeedbackForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(fetch).mockResolvedValue(json({ labels: ["Strong supporter", "Undecided"] }));
  });

  it("loads support level options and blocks submission without an outcome", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(screen.getByText("Choose an outcome before submitting.")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits the chosen outcome, support level, and notes", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.selectOptions(screen.getByLabelText("Support level"), "Strong supporter");
    await user.type(screen.getByLabelText("Notes"), "Great chat");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith({
      outcome: "reached",
      notes: "Great chat",
      supportLevel: "Strong supporter",
    });
  });

  it("shows an error and stays enabled again when submission fails", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("The feedback could not be submitted."));
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(await screen.findByText("The feedback could not be submitted.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit and continue" })).toBeEnabled();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- feedback-form.test.tsx`
Expected: FAIL — `@/components/feedback-form` does not exist yet.

- [ ] **Step 3: Write the component**

`src/components/feedback-form.tsx`:

```tsx
"use client";

import { FormEvent, useEffect, useState } from "react";

interface FeedbackFormProps {
  onSubmit: (input: { outcome: string; notes: string; supportLevel: string }) => Promise<void>;
}

const OUTCOME_OPTIONS: { value: string; label: string }[] = [
  { value: "reached", label: "Reached" },
  { value: "voicemail", label: "Left voicemail" },
  { value: "no_answer", label: "No answer" },
  { value: "wrong_number", label: "Wrong number" },
  { value: "do_not_call", label: "Do not call" },
];

export function FeedbackForm({ onSubmit }: FeedbackFormProps) {
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [supportLevel, setSupportLevel] = useState("");
  const [supportLevelOptions, setSupportLevelOptions] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/contacts/support-levels")
      .then((response) => response.json())
      .then((result: { labels?: string[] }) => {
        if (!cancelled) setSupportLevelOptions(result.labels || []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (!outcome) {
      setError("Choose an outcome before submitting.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({ outcome, notes, supportLevel });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The feedback could not be submitted.");
      setSubmitting(false);
    }
  }

  return (
    <form className="feedback-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="outcome">Outcome</label>
        <select
          id="outcome"
          name="outcome"
          value={outcome}
          onChange={(event) => {
            setOutcome(event.target.value);
            setError(null);
          }}
        >
          <option value="">Choose an outcome</option>
          {OUTCOME_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field-group">
        <label htmlFor="support-level">Support level</label>
        <select
          id="support-level"
          name="support-level"
          value={supportLevel}
          onChange={(event) => setSupportLevel(event.target.value)}
        >
          <option value="">Not assessed</option>
          {supportLevelOptions.map((label) => (
            <option key={label} value={label}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="field-group">
        <label htmlFor="notes">Notes</label>
        <textarea
          id="notes"
          name="notes"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
      {error ? (
        <p className="call-error" role="alert">
          {error}
        </p>
      ) : null}
      <button className="button button--primary" type="submit" disabled={submitting}>
        {submitting ? "Submitting" : "Submit and continue"}
      </button>
    </form>
  );
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- feedback-form.test.tsx`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/components/feedback-form.tsx src/test/feedback-form.test.tsx
git commit -m "Add the post-call feedback form"
```

---

### Task 17: Dialer rewrite

**Files:**
- Modify: `src/components/dialer.tsx`
- Delete: `src/components/number-entry.tsx`
- Modify: `src/test/dialer.test.tsx`

**Interfaces:**
- Consumes: `<ContactCard>`, `PublicContact` (Task 15); `<CallScript>` (Task 14); `<FeedbackForm>` (Task 16); `POST /api/contacts/next`, `GET /api/contacts/support-levels` (Task 9); `POST /api/calls` with `{ contactId, idempotencyKey }` (Task 7); `POST /api/contacts/:id/interactions` (Task 13).

`grep -rn "number-entry\|NumberEntry" src/` confirms `NumberEntry` is only imported by `dialer.tsx` — safe to delete once this task removes that import.

- [ ] **Step 1: Write the failing dialer tests**

Replace the full contents of `src/test/dialer.test.tsx`:

```tsx
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Dialer } from "@/components/dialer";
import type {
  BrowserCallHandlers,
  VoiceDeviceAdapter,
  VoiceDeviceConnectInput,
} from "@/lib/twilio/browser-device";

const callId = "11111111-1111-4111-8111-111111111111";
const contactId = "44444444-4444-4444-8444-444444444444";

class FakeVoiceDevice implements VoiceDeviceAdapter {
  connectInput: VoiceDeviceConnectInput | null = null;
  handlers: BrowserCallHandlers | null = null;
  disconnected = false;
  muted = false;
  destroyed = false;

  async connect(input: VoiceDeviceConnectInput) {
    this.connectInput = input;
    this.handlers = input.handlers;
  }

  disconnect() {
    this.disconnected = true;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
  }

  updateToken() {}

  destroy() {
    this.destroyed = true;
  }

  accept() {
    this.handlers?.onAccepted();
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function claimedContact() {
  return {
    id: contactId,
    firstName: "Alex",
    lastName: "Chen",
    totalDonations: 125.5,
    memberStatus: "Member",
  };
}

function reservedCall(status = "preparing") {
  return {
    id: callId,
    status,
    voicemailState: "not_requested",
    connectedDurationSeconds: null,
    createdAt: "2026-08-18T12:00:00.000Z",
    answeredAt: status === "active" ? "2026-08-18T12:00:03.000Z" : null,
    endedAt: null,
  };
}

function installMicrophone() {
  const stop = vi.fn();
  const selectAudioOutput = vi.fn().mockResolvedValue({ deviceId: "speaker-1" });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }),
      selectAudioOutput,
    },
  });
  return { stop, selectAudioOutput };
}

function defaultFetchHandler(url: string): Response | null {
  if (url === "/api/contacts/next") return json({ contact: claimedContact() });
  if (url === "/api/contacts/support-levels") return json({ labels: [] });
  return null;
}

describe("Dialer", () => {
  beforeEach(() => {
    installMicrophone();
    vi.stubGlobal("fetch", vi.fn());
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "33333333-3333-4333-8333-333333333333",
    );
  });

  it("claims a contact and shows its details without ever rendering a phone number", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={new FakeVoiceDevice()} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));

    expect(await screen.findByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();
    expect(screen.getByText("$125.50")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Call" })).toBeEnabled();
    expect(document.body.textContent).not.toMatch(/\+1\d{10}/);
  });

  it("connects with only the claimed contact, then enables active-call controls", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());

    expect(device.connectInput).toMatchObject({
      token: "voice-token",
      callSessionId: callId,
      outputDeviceId: "speaker-1",
    });

    act(() => device.accept());
    expect(await screen.findByRole("button", { name: "Leave voicemail" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Mute" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Hang up" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();
    expect(document.body.textContent).not.toMatch(/\+1\d{10}/);

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("requires feedback submission after hang-up before Next Contact is available again", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      if (url.endsWith("/hangup")) return json({ call: reservedCall("completed") });
      if (url === `/api/contacts/${contactId}/interactions`) return json({ ok: true });
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    await user.click(await screen.findByRole("button", { name: "Hang up" }));

    expect(await screen.findByLabelText("Outcome")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next Contact" })).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(await screen.findByRole("button", { name: "Next Contact" })).toBeEnabled();
  });

  it("cancels the reserved call when browser voice setup fails and returns to the review card", async () => {
    const device = new FakeVoiceDevice();
    device.connect = vi.fn().mockRejectedValue(new Error("Twilio connection failed"));
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/hangup")) return json({ call: reservedCall("canceled") });
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));

    expect(await screen.findByText("Twilio connection failed")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(`/api/calls/${callId}/hangup`, { method: "POST" });
    expect(await screen.findByRole("button", { name: "Call" })).toBeInTheDocument();
  });

  it("requires feedback after a voicemail handoff instead of jumping straight back to idle", async () => {
    const device = new FakeVoiceDevice();
    let resolveVoicemail!: (response: Response) => void;
    const voicemailResponse = new Promise<Response>((resolve) => {
      resolveVoicemail = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      if (url.endsWith("/voicemail")) return voicemailResponse;
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);
    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    const voicemailButton = await screen.findByRole("button", { name: "Leave voicemail" });
    await user.click(voicemailButton);
    expect(voicemailButton).toBeDisabled();
    expect(device.disconnected).toBe(false);

    resolveVoicemail(
      json({
        call: {
          ...reservedCall("completed"),
          voicemailState: "playing",
        },
      }),
    );

    expect(await screen.findByLabelText("Outcome")).toBeInTheDocument();
    expect(device.disconnected).toBe(true);
  });

  it("keeps the live call connected when voicemail handoff fails", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      if (url.endsWith("/voicemail")) return json({ error: "Voicemail could not start." }, 409);
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);
    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    await user.click(await screen.findByRole("button", { name: "Leave voicemail" }));

    expect(await screen.findByText("Voicemail could not start.")).toBeInTheDocument();
    expect(device.disconnected).toBe(false);
    expect(screen.getByRole("button", { name: "Hang up" })).toBeEnabled();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- dialer.test.tsx`
Expected: FAIL — the dialer still shows the "Canadian phone number" input and "Start call" button.

- [ ] **Step 3: Rewrite the dialer**

Replace the full contents of `src/components/dialer.tsx`:

```tsx
"use client";

import { useEffect, useRef, useState } from "react";
import { CallControls } from "@/components/call-controls";
import { CallScript } from "@/components/call-script";
import { CallStatusRail } from "@/components/call-status";
import { ContactCard, type PublicContact } from "@/components/contact-card";
import { FeedbackForm } from "@/components/feedback-form";
import type { CallStatus, VoicemailState } from "@/lib/calls/domain";
import {
  createVoiceDeviceAdapter,
  type VoiceDeviceAdapter,
} from "@/lib/twilio/browser-device";

interface PublicCall {
  id: string;
  status: CallStatus;
  voicemailState: VoicemailState;
  connectedDurationSeconds: number | null;
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
}

interface OutputSelectingMediaDevices extends MediaDevices {
  selectAudioOutput?: () => Promise<MediaDeviceInfo>;
}

type Phase = "idle" | "reviewing" | "call" | "feedback";

const guardedStatuses = new Set<CallStatus>([
  "preparing",
  "connecting",
  "ringing",
  "active",
  "voicemail_requested",
]);

const terminalStatuses = new Set<CallStatus>([
  "completed",
  "busy",
  "no_answer",
  "failed",
  "canceled",
]);

async function readJson(response: Response) {
  return (await response.json().catch(() => ({}))) as {
    call?: PublicCall;
    contact?: PublicContact;
    available?: boolean;
    token?: string;
    error?: string;
  };
}

export function Dialer({ device }: { device?: VoiceDeviceAdapter }) {
  const [voiceDevice] = useState<VoiceDeviceAdapter>(() => device || createVoiceDeviceAdapter());

  const [phase, setPhase] = useState<Phase>("idle");
  const [contact, setContact] = useState<PublicContact | null>(null);
  const [call, setCall] = useState<PublicCall | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const handedOffSessionIds = useRef(new Set<string>());
  const outputDeviceId = useRef<string | undefined>(undefined);
  const busy = starting || claiming || (call ? guardedStatuses.has(call.status) : false);
  const callId = call?.id;
  const callStatus = call?.status;

  useEffect(() => {
    if (!busy) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [busy]);

  useEffect(() => {
    if (!call?.answeredAt || terminalStatuses.has(call.status)) return;
    const started = new Date(call.answeredAt).getTime();
    const tick = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [call?.answeredAt, call?.status]);

  useEffect(() => {
    if (!callId || !callStatus || terminalStatuses.has(callStatus) || callStatus === "voicemail_playing") return;
    const timer = window.setInterval(async () => {
      const response = await fetch(`/api/calls/${callId}`, { cache: "no-store" });
      if (!response.ok) return;
      const result = await readJson(response);
      if (result.call) {
        setCall(result.call);
        if (terminalStatuses.has(result.call.status)) {
          voiceDevice.disconnect();
          setPhase("feedback");
        }
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [callId, callStatus, voiceDevice]);

  useEffect(() => () => voiceDevice.destroy(), [voiceDevice]);

  async function nextContact() {
    if (busy) return;
    setClaiming(true);
    setError(null);
    try {
      const response = await fetch("/api/contacts/next", { method: "POST" });
      const result = await readJson(response);
      if (!response.ok) throw new Error(result.error || "The next contact could not be loaded.");
      if (!result.contact) {
        setError("No contacts are available right now.");
        return;
      }
      setContact(result.contact);
      setPhase("reviewing");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The next contact could not be loaded.");
    } finally {
      setClaiming(false);
    }
  }

  async function cancelServerCall(sessionId: string) {
    await fetch(`/api/calls/${sessionId}/hangup`, { method: "POST" }).catch(() => undefined);
  }

  async function startCall() {
    if (!contact || busy) return;
    setStarting(true);
    setError(null);
    let reservedSessionId: string | null = null;
    try {
      const mediaDevices = navigator.mediaDevices as OutputSelectingMediaDevices;
      const stream = await mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());

      if (!outputDeviceId.current && typeof mediaDevices.selectAudioOutput === "function") {
        const output = await mediaDevices.selectAudioOutput();
        outputDeviceId.current = output.deviceId;
      }

      const response = await fetch("/api/calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactId: contact.id, idempotencyKey: crypto.randomUUID() }),
      });
      const result = await readJson(response);
      if (!response.ok || !result.call || !result.token) {
        throw new Error(result.error || "The call could not start.");
      }

      setCall(result.call);
      setPhase("call");
      const sessionId = result.call.id;
      reservedSessionId = sessionId;
      await voiceDevice.connect({
        token: result.token,
        callSessionId: sessionId,
        outputDeviceId: outputDeviceId.current,
        handlers: {
          onAccepted: () => void dialRecipient(sessionId),
          onDisconnected: () => {
            if (handedOffSessionIds.current.delete(sessionId)) return;
            void cancelServerCall(sessionId);
            setCall((current) =>
              current?.id === sessionId && !terminalStatuses.has(current.status)
                ? { ...current, status: "completed", endedAt: new Date().toISOString() }
                : current,
            );
            setPhase("feedback");
          },
          onError: (message) => setError(message || "The browser call was interrupted."),
          onReconnecting: () => setError("Connection interrupted. Reconnecting…"),
          onReconnected: () => setError(null),
          onTokenWillExpire: () => void refreshToken(sessionId),
        },
      });
    } catch (caught) {
      if (reservedSessionId) await cancelServerCall(reservedSessionId);
      setError(
        caught instanceof DOMException && caught.name === "NotAllowedError"
          ? "Microphone and speaker access are required to make calls."
          : caught instanceof Error
            ? caught.message
            : "The call could not start.",
      );
      setCall(null);
      setPhase("reviewing");
    } finally {
      setStarting(false);
    }
  }

  async function dialRecipient(sessionId: string) {
    const response = await fetch(`/api/calls/${sessionId}/dial`, { method: "POST" });
    const result = await readJson(response);
    if (!response.ok || !result.call) {
      setError(result.error || "The number could not be dialed.");
      void cancelServerCall(sessionId);
      voiceDevice.disconnect();
      setPhase("feedback");
      return;
    }
    setCall(result.call);
  }

  async function refreshToken(sessionId: string) {
    const response = await fetch(`/api/calls/${sessionId}/token`, { method: "POST" });
    const result = await readJson(response);
    if (response.ok && result.token) voiceDevice.updateToken(result.token);
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    voiceDevice.setMuted(next);
  }

  async function leaveVoicemail() {
    if (!call || call.status !== "active") return;
    setCall({ ...call, status: "voicemail_requested", voicemailState: "requested" });
    setError(null);
    const response = await fetch(`/api/calls/${call.id}/voicemail`, { method: "POST" });
    const result = await readJson(response);
    if (!response.ok || !result.call) {
      setCall({ ...call, status: "active", voicemailState: "failed" });
      setError(result.error || "Voicemail could not start. Stay on the line or hang up.");
      return;
    }
    handedOffSessionIds.current.add(call.id);
    voiceDevice.disconnect();
    setCall(result.call);
    setMuted(false);
    setElapsedSeconds(0);
    setPhase("feedback");
  }

  async function hangUp() {
    if (!call) return;
    void fetch(`/api/calls/${call.id}/hangup`, { method: "POST" });
    voiceDevice.disconnect();
    const answered = ["active", "voicemail_requested", "voicemail_playing"].includes(call.status);
    setCall({
      ...call,
      status: answered ? "completed" : "canceled",
      endedAt: new Date().toISOString(),
    });
    setPhase("feedback");
  }

  async function submitFeedback(input: { outcome: string; notes: string; supportLevel: string }) {
    if (!contact) return;
    const response = await fetch(`/api/contacts/${contact.id}/interactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        outcome: input.outcome,
        notes: input.notes || undefined,
        supportLevel: input.supportLevel || undefined,
        callId: call?.id,
      }),
    });
    const result = await readJson(response);
    if (!response.ok) {
      throw new Error(result.error || "The feedback could not be submitted.");
    }
    reset();
  }

  function reset() {
    setPhase("idle");
    setContact(null);
    setCall(null);
    setMuted(false);
    setElapsedSeconds(0);
    setError(null);
  }

  const displayStatus = call?.status || "idle";
  return (
    <main className="desk-shell">
      <header className="desk-header">
        <div>
          <p className="eyebrow">Campaign call desk</p>
          <p className="desk-title">Make the next call count.</p>
        </div>
        <div className="user-cluster">
          <form action="/api/auth/sign-out" method="post">
            <button className="text-button" type="submit" disabled={busy}>
              Sign out
            </button>
          </form>
        </div>
      </header>

      <section className="call-console">
        <CallStatusRail status={displayStatus} elapsedSeconds={elapsedSeconds} />
        <div className="call-workspace">
          {error ? (
            <p className="call-error" role="alert">
              {error}
            </p>
          ) : null}

          {phase === "idle" ? (
            <div className="primary-action-row">
              <button
                className="button button--primary button--call"
                type="button"
                disabled={claiming}
                onClick={nextContact}
              >
                {claiming ? "Finding contact" : "Next Contact"}
              </button>
            </div>
          ) : null}

          {phase === "reviewing" && contact ? (
            <ContactCard contact={contact} disabled={starting} onCall={startCall} />
          ) : null}

          {phase === "call" && call ? (
            <>
              <CallScript />
              {call.status === "voicemail_playing" ? (
                <div className="handoff-complete">
                  <p>Voicemail is playing</p>
                  <span>You are free to move to the next person. Twilio will finish the message.</span>
                </div>
              ) : (
                <CallControls
                  muted={muted}
                  voicemailPending={call.status === "voicemail_requested"}
                  voicemailEnabled={call.status === "active"}
                  onMute={toggleMute}
                  onVoicemail={leaveVoicemail}
                  onHangUp={hangUp}
                />
              )}
            </>
          ) : null}

          {phase === "feedback" ? <FeedbackForm onSubmit={submitFeedback} /> : null}
        </div>
      </section>
    </main>
  );
}
```

- [ ] **Step 4: Delete the unused number-entry component**

```bash
rm src/components/number-entry.tsx
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- dialer.test.tsx`
Expected: PASS (6 tests).

- [ ] **Step 6: Run the full test suite and typecheck**

Run: `npm test && npm run typecheck && npm run lint`
Expected: all pass — this is the first point every file in the plan compiles and lints together.

- [ ] **Step 7: Commit**

```bash
git add src/components/dialer.tsx src/test/dialer.test.tsx
git rm src/components/number-entry.tsx
git commit -m "Replace manual number entry with the Next Contact flow"
```

---

### Task 18: CSV import script

**Files:**
- Create: `scripts/import-contacts.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: `normalizeCanadianNumber` (`src/lib/phone.ts`, unchanged).
- Produces: `npm run import-contacts -- path/to/file.csv`.

- [ ] **Step 1: Add the `tsx` dev dependency and npm script**

Run: `npm install --save-dev tsx`

In `package.json`, add to `"scripts"` (after `"test:watch"`):

```json
    "import-contacts": "tsx scripts/import-contacts.ts"
```

- [ ] **Step 2: Write the import script**

`scripts/import-contacts.ts`:

```ts
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { normalizeCanadianNumber } from "../src/lib/phone";

interface ImportRow {
  qomon_id: string;
  first_name: string;
  last_name: string;
  phone: string;
  total_donations: string;
  member_status: string;
}

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];
  const headers = lines[0].split(",").map((header) => header.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = (cells[index] || "").trim();
    });
    return row;
  });
}

async function main() {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Usage: npm run import-contacts -- path/to/file.csv");
    process.exit(1);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in the environment.");
    process.exit(1);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const rows = parseCsv(readFileSync(filePath, "utf-8")) as unknown as ImportRow[];

  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;
    const qomonId = Number(row.qomon_id);
    if (!row.qomon_id || !Number.isFinite(qomonId)) {
      console.warn(`Row ${rowNumber}: skipped — invalid or missing qomon_id.`);
      skipped += 1;
      continue;
    }
    if (!row.first_name || !row.last_name) {
      console.warn(`Row ${rowNumber}: skipped — missing first_name or last_name.`);
      skipped += 1;
      continue;
    }
    const phone = normalizeCanadianNumber(row.phone || "");
    if (!phone.ok) {
      console.warn(`Row ${rowNumber}: skipped — ${phone.reason}`);
      skipped += 1;
      continue;
    }
    const totalDonations = row.total_donations ? Number(row.total_donations) : 0;
    if (!Number.isFinite(totalDonations)) {
      console.warn(`Row ${rowNumber}: skipped — invalid total_donations.`);
      skipped += 1;
      continue;
    }

    const { data: existing, error: lookupError } = await admin
      .from("contacts")
      .select("id")
      .eq("qomon_id", qomonId)
      .maybeSingle();
    if (lookupError) {
      console.warn(`Row ${rowNumber}: skipped — ${lookupError.message}`);
      skipped += 1;
      continue;
    }

    const { error: upsertError } = await admin.from("contacts").upsert(
      {
        qomon_id: qomonId,
        first_name: row.first_name,
        last_name: row.last_name,
        phone_e164: phone.e164,
        total_donations: totalDonations,
        member_status: row.member_status || null,
      },
      { onConflict: "qomon_id" },
    );

    if (upsertError) {
      console.warn(`Row ${rowNumber}: skipped — ${upsertError.message}`);
      skipped += 1;
      continue;
    }

    if (existing) updated += 1;
    else added += 1;
  }

  console.log(`Import complete: ${added} added, ${updated} updated, ${skipped} skipped.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
```

- [ ] **Step 3: Verify against a sample file**

Create a scratch file (not committed) with:

```csv
qomon_id,first_name,last_name,phone,total_donations,member_status
101,Alex,Chen,416-555-0198,125.50,Member
102,Priya,Singh,not-a-number,0,Prospect
```

Run: `npm run import-contacts -- /tmp/sample-contacts.csv` against a real or local Supabase project with the migrations from Tasks 1-4 applied.
Expected output: `Import complete: 1 added, 0 updated, 1 skipped.` with a warning logged for row 3 (the invalid phone number).

- [ ] **Step 4: Commit**

```bash
git add scripts/import-contacts.ts package.json package-lock.json
git commit -m "Add the CSV contact import script"
```

---

## Self-Review

**Spec coverage:**

| Spec section | Task(s) |
|---|---|
| §3.1 `contacts` | Task 1 |
| §3.2 `call_audit` alterations | Task 2, 7 |
| §3.3 `contact_interactions` | Task 3 |
| §3.4-3.6 Qomon cache/log tables | Task 4 |
| §4 Claim at assignment time, no timeout | Task 1 (`claim_next_contact`) |
| §5 State machine, `/api/contacts/next`, `/api/calls` contactId, `/api/contacts/:id/interactions` | Tasks 7, 9, 13, 17 |
| §6 Call script | Task 14 |
| §7 Feedback form | Task 16 |
| §8.1-8.2 Qomon access + client | Tasks 10, 11 |
| §8.3 Sync flow, retry cron | Tasks 12, 13 |
| §8.4 Outcome → tag mapping | Task 12 |
| §9 Auth name field | Tasks 5, 6 |
| §10 Logging (durable tables, no new purge) | Tasks 3, 4 (no purge migration added) |
| §11 CSV import | Task 18 |
| §12 Testing (phone-never-rendered assertion, mocked QomonClient, tag mapping, cache paths) | Tasks 11, 12, 15, 17 |

No spec section is without a task.

**Placeholder scan:** No TBD/TODO/"add appropriate error handling" markers were used. The two `// ...verify against a live account` comments in Task 11's `client.ts` are deliberate flags carried over from spec §13's own acknowledged open items (unconfirmed endpoint shapes against live docs) — the code itself is complete and functional against the best-available documentation, not a stub.

**Type consistency fixes made during review:**
- `syncInteractionToQomon`'s original draft always attempted both Qomon targets unconditionally, which would have re-sent an already-successful interaction log to Qomon on every cron retry. Added the `SyncTargets` parameter (Task 12) so both the initial submit (Task 13, always `{interaction: true, supportLevel: outcome has one}`) and the retry cron (Task 13, `{interaction: entry.needsInteractionSync, supportLevel: entry.needsSupportLevelSync}`) only touch what's actually outstanding.
- `TagCache.getTagId` needed access to a `QomonClient` for the cache-miss path; `SupabaseQomonSyncRepository` takes one via its constructor (Task 12) rather than widening the `TagCache` interface itself, keeping `sync.ts`'s interfaces minimal for its own unit tests.
- Confirmed `CallSession.volunteerName`/`contactId` (Task 7), `Contact`/`ContactInteraction` field names (Task 8), and `QomonClient` method signatures (Task 11) are used identically wherever referenced in later tasks (9, 12, 13, 17).
- `call-domain.test.ts` needs no change — it only exercises `canTransition`/`isCallActive`, neither of which touches the renamed/added `CallSession` fields — confirmed by reading the file; not listed as a task.
