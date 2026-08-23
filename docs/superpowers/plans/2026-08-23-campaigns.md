# Campaigns Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make campaigns a first-class concept — each with its own name, owners, volunteer password, call script, voicemail, and contact list — replacing the app's current implicit single-campaign design, while preserving existing production data through a staged migration.

**Architecture:** A new `campaigns` table (plus a `campaign_owners` join table and `admins.is_super_admin`) becomes the scoping root for contacts, call audit, and interactions. Volunteers sign into a specific campaign via that campaign's own shared password (resolved at login by scrypt-verifying against every active campaign's password hash); admins are back-office only and manage campaigns they own (or, as super-admins, all of them) through `/admin`. Existing production data is preserved via a nullable-column migration, a one-time backfill script, then a follow-up `NOT NULL` migration.

**Tech Stack:** Next.js App Router, TypeScript, Supabase (Postgres + Storage), Vitest + Testing Library, existing scrypt password hashing (`src/lib/auth/password.ts`).

**Spec:** `docs/superpowers/specs/2026-08-23-campaigns-design.md`

## Global Constraints

- Volunteer passwords (campaign) and admin passwords use the existing `scrypt:<salt>:<hash>` format from `src/lib/auth/password.ts` — no new hashing scheme.
- A campaign's volunteer password must be unique among all **active** campaigns, enforced at write time (create + change) via a scrypt-verify loop against existing hashes — never at read/login time only.
- `contacts.qomon_id` stays **globally** unique — a Qomon contact belongs to exactly one campaign, never several (per spec).
- Session tokens: `campaignId` is required (non-null) for `role: "volunteer"` and always `null` for `role: "admin"` — enforced both at token-verify time and by the `VolunteerSession` type.
- Admins never place calls — `/dialer` redirects any non-volunteer session away. Admin campaign access is looked up live from `campaign_owners`/`admins.is_super_admin` on every admin-page load, never baked into the session token.
- Only super-admins create campaigns or add/remove a campaign's owners; an owner-admin can manage their own campaign's other settings (name, password, call script, voicemail).
- A campaign's voicemail file, if present, always lives at the deterministic storage key `{campaignId}.mp3` in the existing `voicemail` bucket — no separate DB column for it.
- No placeholders, no TODOs, no speculative abstractions beyond what's specified — YAGNI throughout, matching this codebase's existing style (small repository-interface + service + Supabase-impl layering, `ServiceError` subclasses with a `code`, `safeErrorResponse` translating them to HTTP).
- Follow existing conventions exactly: repository interfaces defined in `service.ts` next to the functions that consume them, Supabase implementations in `supabase-repository.ts`, snake_case DB columns mapped to camelCase domain types via a `toX()` function, module mocking via `vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabaseClient: () => ({...}) }))` in repository tests, fake in-memory repositories in service tests.

---

## Phase 1 — Database

### Task 1: Campaigns schema migration (nullable transition)

**Files:**
- Create: `supabase/migrations/20260823000000_add_campaigns.sql`

**Interfaces:**
- Produces: tables `campaigns`, `campaign_owners`; column `admins.is_super_admin`; nullable `campaign_id` columns on `contacts`, `call_audit`, `contact_interactions`; RPCs `claim_next_contact(p_campaign_id uuid, p_volunteer_name text)` and `reserve_call_session(p_user_id uuid, p_volunteer_name text, p_contact_id uuid, p_campaign_id uuid, p_idempotency_key uuid, p_global_call_limit integer)`; trigger that stamps `contact_interactions.campaign_id` from the referenced contact on insert.

There is no local Supabase CLI or `supabase/config.toml` in this repo (confirmed — `supabase/` only contains `migrations/`). Every prior migration in this repo is verified manually against a real Supabase project (per the README's "Apply the database migrations" section: Supabase CLI or pasting into the SQL editor). This task follows that same convention — there is no automated harness to run raw SQL against in this environment.

- [ ] **Step 1: Write the migration SQL**

Create `supabase/migrations/20260823000000_add_campaigns.sql`:

```sql
create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null,
  volunteer_password_hash text not null,
  call_script text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint campaigns_slug_key unique (slug),
  constraint campaigns_name_not_blank check (length(btrim(name)) > 0),
  constraint campaigns_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

create trigger campaigns_set_updated_at
before update on public.campaigns
for each row execute function public.set_updated_at();

alter table public.campaigns enable row level security;
revoke all on table public.campaigns from anon, authenticated;

create table public.campaign_owners (
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  admin_id uuid not null references public.admins(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (campaign_id, admin_id)
);

alter table public.campaign_owners enable row level security;
revoke all on table public.campaign_owners from anon, authenticated;

alter table public.admins add column is_super_admin boolean not null default false;

-- contacts: campaign scoping (nullable during the transition — see the
-- follow-up migration that adds NOT NULL after the one-time backfill script
-- has assigned every existing row to a campaign).
alter table public.contacts add column campaign_id uuid references public.campaigns(id);

drop index if exists public.contacts_available_idx;
create index contacts_available_idx on public.contacts (campaign_id, contacted) where contacted = false;

drop function if exists public.claim_next_contact(text);

create or replace function public.claim_next_contact(
  p_campaign_id uuid,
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
    where campaign_id = p_campaign_id
      and contacted = false
    order by random()
    limit 1
    for update skip locked
  )
  returning * into claimed;

  return claimed;
end;
$$;

revoke all on function public.claim_next_contact(uuid, text) from public;
grant execute on function public.claim_next_contact(uuid, text) to service_role;

-- call_audit: campaign scoping (nullable during the transition)
alter table public.call_audit add column campaign_id uuid references public.campaigns(id);

drop function if exists public.reserve_call_session(uuid, text, uuid, uuid, integer);

create or replace function public.reserve_call_session(
  p_user_id uuid,
  p_volunteer_name text,
  p_contact_id uuid,
  p_campaign_id uuid,
  p_idempotency_key uuid,
  p_global_call_limit integer default 30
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
  v_contact_campaign_id uuid;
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

  if p_global_call_limit < 1 then
    raise exception using errcode = 'P0001', message = 'INVALID_GLOBAL_CALL_LIMIT';
  end if;

  if active_count >= p_global_call_limit then
    raise exception using errcode = 'P0001', message = 'GLOBAL_CALL_LIMIT';
  end if;

  select phone_e164, campaign_id into v_destination_e164, v_contact_campaign_id
  from public.contacts
  where id = p_contact_id;

  if v_destination_e164 is null then
    raise exception using errcode = 'P0001', message = 'CONTACT_NOT_FOUND';
  end if;

  if v_contact_campaign_id is distinct from p_campaign_id then
    raise exception using errcode = 'P0001', message = 'CONTACT_CAMPAIGN_MISMATCH';
  end if;

  insert into public.call_audit (
    id,
    user_id,
    volunteer_name,
    contact_id,
    campaign_id,
    destination_e164,
    conference_name,
    idempotency_key
  ) values (
    new_id,
    p_user_id,
    btrim(p_volunteer_name),
    p_contact_id,
    p_campaign_id,
    v_destination_e164,
    'call_' || replace(new_id::text, '-', ''),
    p_idempotency_key
  ) returning * into created;

  return created;
end;
$$;

revoke all on function public.reserve_call_session(uuid, text, uuid, uuid, uuid, integer) from public;
grant execute on function public.reserve_call_session(uuid, text, uuid, uuid, uuid, integer) to service_role;

-- contact_interactions: campaign scoping (nullable during the transition).
-- Stamped from the referenced contact by trigger rather than trusted from
-- the app layer, so it's always correct regardless of what the repository
-- passes.
alter table public.contact_interactions add column campaign_id uuid references public.campaigns(id);

create or replace function public.set_contact_interaction_campaign_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  select campaign_id into new.campaign_id from public.contacts where id = new.contact_id;
  return new;
end;
$$;

create trigger contact_interactions_set_campaign_id
before insert on public.contact_interactions
for each row execute function public.set_contact_interaction_campaign_id();
```

- [ ] **Step 2: Review the SQL for syntax correctness**

Read the file back and check: every `create table` has matching parens, every `create or replace function` body is closed with `$$;`, every new object has RLS enabled and `revoke all ... from anon, authenticated` (matching the pattern in every existing migration in `supabase/migrations/`), and the two `drop function if exists` lines target the exact old signatures being replaced (`claim_next_contact(text)` and `reserve_call_session(uuid, text, uuid, uuid, integer)` — confirm these match `supabase/migrations/20260819000000_add_contacts.sql` and `supabase/migrations/20260819000100_alter_call_audit_for_contacts.sql` exactly).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/20260823000000_add_campaigns.sql
git commit -m "Add campaigns, campaign_owners, and campaign-scoped RPCs"
```

---

## Phase 2 — Auth foundation

### Task 2: Session token gains campaignId

**Files:**
- Modify: `src/lib/auth/session.ts`
- Modify: `src/test/session.test.ts`
- Modify: `src/test/admin-password.test.ts` (its `createSessionToken` calls use the old 2-arg signature)

**Interfaces:**
- Produces: `Session { id, name, role, campaignId: string | null }`, `VolunteerSession extends Session { role: "volunteer"; campaignId: string }`, `signSessionToken(secret, sessionId, name, role, campaignId, expiresAtMs)`, `verifySessionToken(secret, token, now?) => { sessionId, name, role, campaignId } | null`, `createSessionToken(name, role, campaignId) => { token, maxAgeSeconds }`, `requireVolunteerSession(): Promise<VolunteerSession>`.
- Consumes: nothing new (uses existing `getAuthConfig()` for `authSessionSecret`).

- [ ] **Step 1: Write the failing tests**

Replace `src/test/session.test.ts` in full:

```typescript
import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken } from "@/lib/auth/session";

const secret = "test-secret";
const campaignId = "55555555-5555-4555-8555-555555555555";

describe("session token", () => {
  it("round-trips a session id, name, role, and campaign id for a volunteer", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );

    expect(verifySessionToken(secret, token)).toEqual({
      sessionId,
      name: "Jamie Rivera",
      role: "volunteer",
      campaignId,
    });
  });

  it("round-trips an admin role with a null campaign id", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Will", "admin", null, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toEqual({
      sessionId,
      name: "Will",
      role: "admin",
      campaignId: null,
    });
  });

  it("round-trips a name containing special characters", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "O'Brien & Co.",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );

    expect(verifySessionToken(secret, token)).toEqual({
      sessionId,
      name: "O'Brien & Co.",
      role: "volunteer",
      campaignId,
    });
  });

  it("rejects a volunteer token with no campaign id", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", "volunteer", null, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects an admin token that carries a campaign id", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Will", "admin", campaignId, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects a token whose signature was tampered with", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]}.${parts[3]}.${parts[4]}.deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token with a tampered role", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.admin.${parts[3]}.${parts[4]}.${parts[5]}`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token with an invalid role", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.superadmin.${parts[3]}.${parts[4]}.${parts[5]}`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );

    expect(verifySessionToken("other-secret", token)).toBeNull();
  });

  it("rejects an expired token", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() - 1000,
    );

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects a malformed token", () => {
    expect(verifySessionToken(secret, "not-a-real-token")).toBeNull();
  });

  it("rejects a token in the old (pre-campaign) five-part format", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const payload = `${sessionId}.Jamie%20Rivera.volunteer.${Date.now() + 1000}`;
    expect(verifySessionToken(secret, `${payload}.deadbeef`)).toBeNull();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- session.test.ts`
Expected: FAIL — `signSessionToken`/`verifySessionToken` still take the old 5-arg/token-format signature, so calls with 6 args and the new expected shape won't match.

- [ ] **Step 3: Rewrite `src/lib/auth/session.ts`**

```typescript
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getAuthConfig } from "@/lib/config";

export const SESSION_COOKIE_NAME = "dialer_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export type SessionRole = "volunteer" | "admin";

export interface Session {
  id: string;
  name: string;
  role: SessionRole;
  campaignId: string | null;
}

export interface VolunteerSession extends Session {
  role: "volunteer";
  campaignId: string;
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
  role: SessionRole,
  campaignId: string | null,
  expiresAtMs: number,
): string {
  const encodedName = encodeURIComponent(name).replace(/\./g, '%2E');
  const payload = `${sessionId}.${encodedName}.${role}.${campaignId ?? ""}.${expiresAtMs}`;
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${signature}`;
}

export function verifySessionToken(
  secret: string,
  token: string,
  now = Date.now(),
): { sessionId: string; name: string; role: SessionRole; campaignId: string | null } | null {
  const parts = token.split(".");
  if (parts.length !== 6) return null;
  const [sessionId, encodedName, roleRaw, campaignIdRaw, expiresAtRaw, signature] = parts;
  const expiresAtMs = Number(expiresAtRaw);
  if (!sessionId || !encodedName || !signature || !Number.isFinite(expiresAtMs)) return null;
  if (roleRaw !== "volunteer" && roleRaw !== "admin") return null;
  // A volunteer session must always carry the campaign it signed into; an
  // admin session must never carry one (admin campaign access is looked up
  // live from campaign_owners/is_super_admin, not from the token). Reject
  // either mismatch here so a tampered or malformed token can't produce a
  // Session that violates that invariant anywhere downstream.
  if (roleRaw === "volunteer" && !campaignIdRaw) return null;
  if (roleRaw === "admin" && campaignIdRaw) return null;

  const expectedSignature = createHmac("sha256", secret)
    .update(`${sessionId}.${encodedName}.${roleRaw}.${campaignIdRaw}.${expiresAtRaw}`)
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

  return { sessionId, name, role: roleRaw, campaignId: campaignIdRaw || null };
}

export function createSessionToken(
  name: string,
  role: SessionRole,
  campaignId: string | null,
): { token: string; maxAgeSeconds: number } {
  const { authSessionSecret } = getAuthConfig();
  const sessionId = randomUUID();
  const expiresAtMs = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  return {
    token: signSessionToken(authSessionSecret, sessionId, name, role, campaignId, expiresAtMs),
    maxAgeSeconds: SESSION_MAX_AGE_SECONDS,
  };
}

export async function getSession(): Promise<Session | null> {
  const { authSessionSecret } = getAuthConfig();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const verified = verifySessionToken(authSessionSecret, token);
  return verified
    ? { id: verified.sessionId, name: verified.name, role: verified.role, campaignId: verified.campaignId }
    : null;
}

export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) throw new AuthorizationError();
  return session;
}

export async function requireAdminSession(): Promise<Session> {
  const session = await requireSession();
  if (session.role !== "admin") throw new AuthorizationError();
  return session;
}

export async function requireVolunteerSession(): Promise<VolunteerSession> {
  const session = await requireSession();
  if (session.role !== "volunteer" || !session.campaignId) throw new AuthorizationError();
  return session as VolunteerSession;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- session.test.ts`
Expected: PASS

- [ ] **Step 5: Fix `src/test/admin-password.test.ts`'s `createSessionToken` calls**

That file calls the old 2-arg `createSessionToken("Will", "admin")` / `createSessionToken("Jamie Rivera", "volunteer")` and stubs an env var that no longer exists. Apply two edits:

Remove the now-unused env stub (line 39): delete `    vi.stubEnv("DIALER_PASSWORD", "correct-horse-battery-staple");` from the `beforeEach` block.

Update both `createSessionToken` call sites to the new 3-arg signature:

```typescript
    sessionCookieValue = createSessionToken("Will", "admin", null).token;
```

and

```typescript
    sessionCookieValue = createSessionToken("Jamie Rivera", "volunteer").token;
```

becomes

```typescript
    sessionCookieValue = createSessionToken("Jamie Rivera", "volunteer", "66666666-6666-4666-8666-666666666666").token;
```

- [ ] **Step 6: Run the full test suite to check for other breakage**

Run: `npm test`
Expected: `session.test.ts` and `admin-password.test.ts` pass. `auth-login.test.ts` will still fail — that's expected and fixed in Task 9. Other failures around `createSessionToken`/`Session` call sites are expected until later tasks land; note them but don't fix out-of-scope files yet.

- [ ] **Step 7: Commit**

```bash
git add src/lib/auth/session.ts src/test/session.test.ts src/test/admin-password.test.ts
git commit -m "Add campaignId to the session token and add requireVolunteerSession"
```

---

### Task 3: Admins module gains is_super_admin, listAdmins, promoteToSuperAdmin, resolveAdminActor

**Files:**
- Modify: `src/lib/auth/admins.ts`
- Modify: `src/test/admins.test.ts`

**Interfaces:**
- Consumes: `Session` from `@/lib/auth/session` (Task 2), `AuthorizationError` from same.
- Produces: `AdminRow { id, name, passwordHash, isSuperAdmin }`, `AdminSummary { id, name }`, `AdminActor { id: string; isSuperAdmin: boolean }`, `findAdminByName(name): Promise<AdminRow | null>` (now also selects `is_super_admin`), `updateAdminPassword(id, hash): Promise<void>` (unchanged), `listAdmins(): Promise<AdminSummary[]>`, `promoteToSuperAdmin(adminId): Promise<void>`, `resolveAdminActor(session: Session): Promise<AdminActor & { name: string }>`.

- [ ] **Step 1: Write the failing tests**

Append to `src/test/admins.test.ts` (keep the existing `describe` blocks for `findAdminByName`/`updateAdminPassword`, updating the two existing `findAdminByName` mock rows and assertions to include `is_super_admin`/`isSuperAdmin`, then add new `describe` blocks). Full replacement of the file:

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";

const maybeSingle = vi.fn();
const eqForSelect = vi.fn();
const select = vi.fn();
const eqForUpdate = vi.fn();
const update = vi.fn();
const order = vi.fn();
const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ from }),
}));

// findAdminByName/updateAdminPassword/etc. must be imported after the mock
// above is registered so their module-level `createAdminSupabaseClient()`
// call picks up the mocked client.
const { findAdminByName, updateAdminPassword, listAdmins, promoteToSuperAdmin, resolveAdminActor } =
  await import("@/lib/auth/admins");
const { AuthorizationError } = await import("@/lib/auth/session");

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ select, update });
  select.mockReturnValue({ eq: eqForSelect, order });
  eqForSelect.mockReturnValue({ maybeSingle });
  update.mockReturnValue({ eq: eqForUpdate });
});

describe("findAdminByName", () => {
  it("looks up by normalized (trimmed, lowercased) name", async () => {
    maybeSingle.mockResolvedValue({
      data: { id: "admin-1", name: "Will", password_hash: "scrypt:aa:bb", is_super_admin: true },
      error: null,
    });

    const result = await findAdminByName("  WILL  ");

    expect(from).toHaveBeenCalledWith("admins");
    expect(eqForSelect).toHaveBeenCalledWith("name_normalized", "will");
    expect(result).toEqual({
      id: "admin-1",
      name: "Will",
      passwordHash: "scrypt:aa:bb",
      isSuperAdmin: true,
    });
  });

  it("returns null when no admin matches", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });

    expect(await findAdminByName("Nobody")).toBeNull();
  });

  it("returns null for a blank name without querying the database", async () => {
    expect(await findAdminByName("   ")).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it("throws when the database returns an error", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: { message: "boom" } });

    await expect(findAdminByName("Will")).rejects.toThrow("Failed to look up admin: boom");
  });
});

describe("updateAdminPassword", () => {
  it("updates the password hash for the given admin id", async () => {
    eqForUpdate.mockResolvedValue({ error: null });

    await updateAdminPassword("admin-1", "scrypt:cc:dd");

    expect(update).toHaveBeenCalledWith({ password_hash: "scrypt:cc:dd" });
    expect(eqForUpdate).toHaveBeenCalledWith("id", "admin-1");
  });

  it("throws when the database returns an error", async () => {
    eqForUpdate.mockResolvedValue({ error: { message: "boom" } });

    await expect(updateAdminPassword("admin-1", "scrypt:cc:dd")).rejects.toThrow(
      "Failed to update admin password: boom",
    );
  });
});

describe("listAdmins", () => {
  it("lists all admins ordered by name", async () => {
    order.mockResolvedValue({
      data: [
        { id: "admin-1", name: "Ana" },
        { id: "admin-2", name: "Will" },
      ],
      error: null,
    });

    const result = await listAdmins();

    expect(from).toHaveBeenCalledWith("admins");
    expect(select).toHaveBeenCalledWith("id, name");
    expect(order).toHaveBeenCalledWith("name");
    expect(result).toEqual([
      { id: "admin-1", name: "Ana" },
      { id: "admin-2", name: "Will" },
    ]);
  });

  it("throws when the database returns an error", async () => {
    order.mockResolvedValue({ data: null, error: { message: "boom" } });

    await expect(listAdmins()).rejects.toThrow("Failed to list admins: boom");
  });
});

describe("promoteToSuperAdmin", () => {
  it("sets is_super_admin true for the given admin id", async () => {
    eqForUpdate.mockResolvedValue({ error: null });

    await promoteToSuperAdmin("admin-1");

    expect(update).toHaveBeenCalledWith({ is_super_admin: true });
    expect(eqForUpdate).toHaveBeenCalledWith("id", "admin-1");
  });

  it("throws when the database returns an error", async () => {
    eqForUpdate.mockResolvedValue({ error: { message: "boom" } });

    await expect(promoteToSuperAdmin("admin-1")).rejects.toThrow("Failed to promote admin: boom");
  });
});

describe("resolveAdminActor", () => {
  it("returns the actor's admin id, name, and super-admin flag for an admin session", async () => {
    maybeSingle.mockResolvedValue({
      data: { id: "admin-1", name: "Will", password_hash: "scrypt:aa:bb", is_super_admin: true },
      error: null,
    });

    const result = await resolveAdminActor({
      id: "session-1",
      name: "Will",
      role: "admin",
      campaignId: null,
    });

    expect(result).toEqual({ id: "admin-1", name: "Will", isSuperAdmin: true });
  });

  it("throws AuthorizationError for a volunteer session", async () => {
    await expect(
      resolveAdminActor({ id: "session-1", name: "Jamie", role: "volunteer", campaignId: "campaign-1" }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect(from).not.toHaveBeenCalled();
  });

  it("throws AuthorizationError when the session's name no longer matches an admin row", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });

    await expect(
      resolveAdminActor({ id: "session-1", name: "Ghost", role: "admin", campaignId: null }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- admins.test.ts`
Expected: FAIL — `listAdmins`, `promoteToSuperAdmin`, `resolveAdminActor` don't exist yet, and `findAdminByName` doesn't select/return `is_super_admin`/`isSuperAdmin`.

- [ ] **Step 3: Rewrite `src/lib/auth/admins.ts`**

```typescript
import { AuthorizationError, type Session } from "@/lib/auth/session";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export interface AdminRow {
  id: string;
  name: string;
  passwordHash: string;
  isSuperAdmin: boolean;
}

export interface AdminSummary {
  id: string;
  name: string;
}

export interface AdminActor {
  id: string;
  isSuperAdmin: boolean;
}

export async function findAdminByName(name: string): Promise<AdminRow | null> {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return null;

  const supabase = createAdminSupabaseClient();
  const { data, error } = await supabase
    .from("admins")
    .select("id, name, password_hash, is_super_admin")
    .eq("name_normalized", normalized)
    .maybeSingle();

  if (error) throw new Error(`Failed to look up admin: ${error.message}`);
  if (!data) return null;

  return {
    id: data.id,
    name: data.name,
    passwordHash: data.password_hash,
    isSuperAdmin: data.is_super_admin,
  };
}

export async function updateAdminPassword(id: string, passwordHash: string): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { error } = await supabase.from("admins").update({ password_hash: passwordHash }).eq("id", id);
  if (error) throw new Error(`Failed to update admin password: ${error.message}`);
}

export async function listAdmins(): Promise<AdminSummary[]> {
  const supabase = createAdminSupabaseClient();
  const { data, error } = await supabase.from("admins").select("id, name").order("name");
  if (error) throw new Error(`Failed to list admins: ${error.message}`);
  return (data || []).map((row) => ({ id: row.id, name: row.name }));
}

export async function promoteToSuperAdmin(adminId: string): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { error } = await supabase.from("admins").update({ is_super_admin: true }).eq("id", adminId);
  if (error) throw new Error(`Failed to promote admin: ${error.message}`);
}

// Every admin-scoped route/page needs the admin's real database id (not the
// session's random per-login sessionId) to check campaign ownership — this
// re-derives it the same way src/app/api/admin/password/route.ts already
// does, so that lookup isn't duplicated at every call site.
export async function resolveAdminActor(session: Session): Promise<AdminActor & { name: string }> {
  if (session.role !== "admin") throw new AuthorizationError();
  const admin = await findAdminByName(session.name);
  if (!admin) throw new AuthorizationError();
  return { id: admin.id, name: admin.name, isSuperAdmin: admin.isSuperAdmin };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- admins.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/auth/admins.ts src/test/admins.test.ts
git commit -m "Add super-admin flag, listAdmins, and resolveAdminActor"
```

---

### Task 4: Config drops DIALER_PASSWORD and the global voicemail object name

**Files:**
- Modify: `src/lib/config.ts`
- Modify: `.env.example`

**Interfaces:**
- Produces: `AuthConfig { authSessionSecret: string }` (no more `dialerPassword`), `ServerConfig` without `voicemailObject` (keeps `voicemailBucket`).
- Consumes: nothing new.

No test file exists for `config.ts` today (confirmed — `src/test/` has no `config.test.ts`; `getAuthConfig`/`getServerConfig` are exercised indirectly through the routes that call them). This task follows that convention: no new test file, verified by the routes' own tests in later tasks and by `npm run typecheck`.

- [ ] **Step 1: Edit `src/lib/config.ts`**

Remove `dialerPassword` from `AuthConfig` and its assignment in `getAuthConfig()`:

```typescript
export interface AuthConfig {
  authSessionSecret: string;
}
```

```typescript
export function getAuthConfig(): AuthConfig {
  return {
    authSessionSecret: requireEnv("AUTH_SESSION_SECRET"),
  };
}
```

Remove `voicemailObject` from `ServerConfig` and its assignment in `getServerConfig()` (keep `voicemailBucket` and its line unchanged):

```typescript
export interface ServerConfig extends PublicConfig {
  appBaseUrl: string;
  supabaseServiceRoleKey: string;
  twilioAccountSid: string;
  twilioApiKeySid: string;
  twilioApiKeySecret: string;
  twilioAuthToken: string;
  twilioTwimlAppSid: string;
  twilioPhoneNumber: string;
  voicemailBucket: string;
  maxConcurrentCalls: number;
}
```

```typescript
export function getServerConfig(): ServerConfig {
  const publicConfig = getPublicConfig();
  return {
    ...publicConfig,
    appBaseUrl: requireEnv("APP_BASE_URL").replace(/\/$/, ""),
    supabaseServiceRoleKey: requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
    twilioAccountSid: requireEnv("TWILIO_ACCOUNT_SID"),
    twilioApiKeySid: requireEnv("TWILIO_API_KEY_SID"),
    twilioApiKeySecret: requireEnv("TWILIO_API_KEY_SECRET"),
    twilioAuthToken: requireEnv("TWILIO_AUTH_TOKEN"),
    twilioTwimlAppSid: requireEnv("TWILIO_TWIML_APP_SID"),
    twilioPhoneNumber: requireEnv("TWILIO_PHONE_NUMBER"),
    voicemailBucket: process.env.SUPABASE_VOICEMAIL_BUCKET?.trim() || "voicemail",
    maxConcurrentCalls: getMaxConcurrentCalls(),
  };
}
```

- [ ] **Step 2: Edit `.env.example`**

Remove the `DIALER_PASSWORD=replace_me` line (the campaign backfill script in Task 25 still reads `DIALER_PASSWORD` directly from `process.env` for one-time use, but it's no longer part of the app's required config, so drop it from the example file's main block — keep a one-line comment where it was noting it's only needed transiently for the backfill script):

Replace:
```env
# Shared call-desk password and the secret used to sign session cookies.
# Generate AUTH_SESSION_SECRET with: openssl rand -hex 32
DIALER_PASSWORD=replace_me
AUTH_SESSION_SECRET=replace_me
```
with:
```env
# Secret used to sign session cookies. Generate with: openssl rand -hex 32
AUTH_SESSION_SECRET=replace_me
```

Replace:
```env
# Private Supabase Storage object containing the central MP3
SUPABASE_VOICEMAIL_BUCKET=voicemail
SUPABASE_VOICEMAIL_OBJECT=central.mp3
```
with:
```env
# Private Supabase Storage bucket holding each campaign's voicemail MP3,
# stored at the deterministic key `{campaignId}.mp3`.
SUPABASE_VOICEMAIL_BUCKET=voicemail
```

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: fails only at `src/app/api/auth/login/route.ts:28` (`getAuthConfig().dialerPassword` — fixed in Task 9) and `src/app/api/calls/[id]/voicemail/route.ts:21` (`config.voicemailObject` — fixed in Task 16). No other errors should reference `dialerPassword` or `voicemailObject`.

- [ ] **Step 4: Commit**

```bash
git add src/lib/config.ts .env.example
git commit -m "Drop DIALER_PASSWORD and the global voicemail object name from config"
```

---

## Phase 3 — Campaigns core

### Task 5: Campaigns domain types

**Files:**
- Create: `src/lib/campaigns/domain.ts`
- Test: `src/test/campaigns-domain.test.ts`

**Interfaces:**
- Produces: `Campaign { id, name, slug, callScript, isActive, createdAt, updatedAt }`, `CampaignOwner { adminId, name }`, `slugify(name: string): string`.

- [ ] **Step 1: Write the failing test**

Create `src/test/campaigns-domain.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { slugify } from "@/lib/campaigns/domain";

describe("slugify", () => {
  it("lowercases and hyphenates a plain name", () => {
    expect(slugify("Spring Canvass")).toBe("spring-canvass");
  });

  it("collapses runs of non-alphanumeric characters into one hyphen", () => {
    expect(slugify("Mike Morrice --- 2026!!")).toBe("mike-morrice-2026");
  });

  it("trims leading and trailing hyphens", () => {
    expect(slugify("  !!Spring Canvass!!  ")).toBe("spring-canvass");
  });

  it("returns an empty string for a name with no alphanumeric characters", () => {
    expect(slugify("!!!")).toBe("");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- campaigns-domain.test.ts`
Expected: FAIL — `@/lib/campaigns/domain` doesn't exist yet.

- [ ] **Step 3: Create `src/lib/campaigns/domain.ts`**

```typescript
export interface Campaign {
  id: string;
  name: string;
  slug: string;
  callScript: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignOwner {
  adminId: string;
  name: string;
}

export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- campaigns-domain.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/campaigns/domain.ts src/test/campaigns-domain.test.ts
git commit -m "Add campaigns domain types and slugify"
```

---

### Task 6: Campaigns service

**Files:**
- Create: `src/lib/campaigns/service.ts`
- Test: `src/test/campaigns-service.test.ts`

**Interfaces:**
- Consumes: `Campaign`, `CampaignOwner`, `slugify` from `@/lib/campaigns/domain` (Task 5); `hashPassword`, `verifyPassword` from `@/lib/auth/password` (existing).
- Produces: `CampaignRepository` interface; `AdminActor { id, isSuperAdmin }`; `CampaignServiceError` with codes `INVALID_NAME | SLUG_UNAVAILABLE | PASSWORD_TOO_SHORT | PASSWORD_NOT_UNIQUE | CAMPAIGN_NOT_FOUND | NOT_AUTHORIZED`; functions `createCampaign`, `getManagedCampaign`, `getCampaignOrThrow`, `listAccessibleCampaigns`, `listCampaignOwners`, `renameCampaign`, `setCampaignCallScript`, `setCampaignPassword`, `addCampaignOwner`, `removeCampaignOwner`, `findCampaignIdForVolunteerPassword`.

This is the riskiest piece of business logic in the whole feature (password-uniqueness enforcement, access control), so it gets the most thorough test coverage, using the same fake-in-memory-repository style as `src/test/contacts-service.test.ts`.

- [ ] **Step 1: Write the failing tests**

Create `src/test/campaigns-service.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { hashPassword } from "@/lib/auth/password";
import type { Campaign, CampaignOwner } from "@/lib/campaigns/domain";
import {
  addCampaignOwner,
  createCampaign,
  findCampaignIdForVolunteerPassword,
  getManagedCampaign,
  listAccessibleCampaigns,
  listCampaignOwners,
  removeCampaignOwner,
  renameCampaign,
  setCampaignCallScript,
  setCampaignPassword,
  type CampaignRepository,
} from "@/lib/campaigns/service";

const superAdmin = { id: "admin-super", isSuperAdmin: true };
const owner = { id: "admin-owner", isSuperAdmin: false };
const stranger = { id: "admin-stranger", isSuperAdmin: false };

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: "campaign-1",
    name: "Spring Canvass",
    slug: "spring-canvass",
    callScript: "Hi, I'm calling on behalf of...",
    isActive: true,
    createdAt: "2026-08-18T12:00:00.000Z",
    updatedAt: "2026-08-18T12:00:00.000Z",
    ...overrides,
  };
}

class FakeCampaignRepository implements CampaignRepository {
  campaigns = new Map<string, Campaign>();
  ownersByCampaign = new Map<string, Set<string>>();
  adminNames = new Map<string, string>([
    ["admin-owner", "Owner Admin"],
    ["admin-super", "Super Admin"],
  ]);
  created: Array<{ name: string; slug: string; passwordHash: string }> = [];
  nextId = 1;

  async create(input: { name: string; slug: string; passwordHash: string }): Promise<Campaign> {
    this.created.push(input);
    const campaign = makeCampaign({
      id: `campaign-${this.nextId++}`,
      name: input.name,
      slug: input.slug,
    });
    this.campaigns.set(campaign.id, campaign);
    this.passwordHashes.set(campaign.id, input.passwordHash);
    return campaign;
  }

  async findById(id: string): Promise<Campaign | null> {
    return this.campaigns.get(id) || null;
  }

  async findBySlug(slug: string): Promise<Campaign | null> {
    return [...this.campaigns.values()].find((campaign) => campaign.slug === slug) || null;
  }

  async listAll(): Promise<Campaign[]> {
    return [...this.campaigns.values()];
  }

  async listForOwner(adminId: string): Promise<Campaign[]> {
    return [...this.campaigns.values()].filter((campaign) =>
      this.ownersByCampaign.get(campaign.id)?.has(adminId),
    );
  }

  async listOwners(campaignId: string): Promise<CampaignOwner[]> {
    return [...(this.ownersByCampaign.get(campaignId) || [])].map((adminId) => ({
      adminId,
      name: this.adminNames.get(adminId) || "",
    }));
  }

  async isOwner(campaignId: string, adminId: string): Promise<boolean> {
    return this.ownersByCampaign.get(campaignId)?.has(adminId) || false;
  }

  async addOwner(campaignId: string, adminId: string): Promise<void> {
    const owners = this.ownersByCampaign.get(campaignId) || new Set<string>();
    owners.add(adminId);
    this.ownersByCampaign.set(campaignId, owners);
  }

  async removeOwner(campaignId: string, adminId: string): Promise<void> {
    this.ownersByCampaign.get(campaignId)?.delete(adminId);
  }

  async updateName(campaignId: string, name: string): Promise<void> {
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, name });
  }

  async updateCallScript(campaignId: string, callScript: string): Promise<void> {
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, callScript });
  }

  passwordHashes = new Map<string, string>();

  async updatePasswordHash(campaignId: string, passwordHash: string): Promise<void> {
    this.passwordHashes.set(campaignId, passwordHash);
  }

  async listActivePasswordHashes(): Promise<Array<{ campaignId: string; passwordHash: string }>> {
    return [...this.campaigns.values()]
      .filter((campaign) => campaign.isActive)
      .map((campaign) => ({
        campaignId: campaign.id,
        passwordHash: this.passwordHashes.get(campaign.id) || "",
      }));
  }
}

describe("createCampaign", () => {
  it("rejects a non-super-admin", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "Spring Canvass", volunteerPassword: "long-enough", ownerAdminIds: [] }, owner, repository),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect(repository.created).toEqual([]);
  });

  it("rejects a blank name", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "   ", volunteerPassword: "long-enough", ownerAdminIds: [] }, superAdmin, repository),
    ).rejects.toMatchObject({ code: "INVALID_NAME" });
  });

  it("rejects a password shorter than 8 characters", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "Spring Canvass", volunteerPassword: "short", ownerAdminIds: [] }, superAdmin, repository),
    ).rejects.toMatchObject({ code: "PASSWORD_TOO_SHORT" });
  });

  it("rejects a password that collides with another active campaign's password", async () => {
    const repository = new FakeCampaignRepository();
    const existing = await repository.create({ name: "Existing", slug: "existing", passwordHash: await hashPassword("shared-secret-1") });
    await repository.updatePasswordHash(existing.id, await hashPassword("shared-secret-1"));

    await expect(
      createCampaign(
        { name: "Spring Canvass", volunteerPassword: "shared-secret-1", ownerAdminIds: [] },
        superAdmin,
        repository,
      ),
    ).rejects.toMatchObject({ code: "PASSWORD_NOT_UNIQUE" });
  });

  it("creates a campaign with a derived slug, hashed password, and initial owners", async () => {
    const repository = new FakeCampaignRepository();

    const campaign = await createCampaign(
      { name: "Spring Canvass!", volunteerPassword: "long-enough-1", ownerAdminIds: ["admin-owner"] },
      superAdmin,
      repository,
    );

    expect(repository.created).toEqual([
      { name: "Spring Canvass!", slug: "spring-canvass", passwordHash: expect.stringMatching(/^scrypt:/) },
    ]);
    expect(campaign.name).toBe("Spring Canvass!");
    expect(await repository.isOwner(campaign.id, "admin-owner")).toBe(true);
  });

  it("appends a numeric suffix when the derived slug is already taken", async () => {
    const repository = new FakeCampaignRepository();
    await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });

    const campaign = await createCampaign(
      { name: "Spring Canvass", volunteerPassword: "long-enough-2", ownerAdminIds: [] },
      superAdmin,
      repository,
    );

    // created[0] is the seed row inserted directly above; created[1] is the
    // one createCampaign() itself produced.
    expect(repository.created[1].slug).toBe("spring-canvass-2");
    expect(campaign.slug).toBe("spring-canvass-2");
  });
});

describe("access control", () => {
  it("getManagedCampaign allows the owner and rejects a stranger", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.addOwner(campaign.id, owner.id);

    await expect(getManagedCampaign(campaign.id, owner, repository)).resolves.toMatchObject({ id: campaign.id });
    await expect(getManagedCampaign(campaign.id, stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
  });

  it("getManagedCampaign always allows a super-admin", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });

    await expect(getManagedCampaign(campaign.id, superAdmin, repository)).resolves.toMatchObject({ id: campaign.id });
  });

  it("getManagedCampaign rejects an unknown campaign id", async () => {
    const repository = new FakeCampaignRepository();
    await expect(getManagedCampaign("nope", superAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
  });

  it("listAccessibleCampaigns returns every campaign for a super-admin and only owned ones otherwise", async () => {
    const repository = new FakeCampaignRepository();
    const owned = await repository.create({ name: "Owned", slug: "owned", passwordHash: "scrypt:aa:bb" });
    await repository.create({ name: "Not owned", slug: "not-owned", passwordHash: "scrypt:cc:dd" });
    await repository.addOwner(owned.id, owner.id);

    expect(await listAccessibleCampaigns(owner, repository)).toEqual([owned]);
    expect((await listAccessibleCampaigns(superAdmin, repository)).length).toBe(2);
  });

  it("renameCampaign and setCampaignCallScript reject a stranger", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });

    await expect(renameCampaign(campaign.id, "New name", stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignCallScript(campaign.id, "New script", stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
  });

  it("renameCampaign trims and rejects a blank name", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.addOwner(campaign.id, owner.id);

    await renameCampaign(campaign.id, "  New Name  ", owner, repository);
    expect((await repository.findById(campaign.id))?.name).toBe("New Name");

    await expect(renameCampaign(campaign.id, "   ", owner, repository)).rejects.toMatchObject({
      code: "INVALID_NAME",
    });
  });

  it("addCampaignOwner and removeCampaignOwner require a super-admin even for the campaign's own owner", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.addOwner(campaign.id, owner.id);

    await expect(addCampaignOwner(campaign.id, "admin-new", owner, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });

    await addCampaignOwner(campaign.id, "admin-new", superAdmin, repository);
    expect(await repository.isOwner(campaign.id, "admin-new")).toBe(true);

    await removeCampaignOwner(campaign.id, "admin-new", superAdmin, repository);
    expect(await repository.isOwner(campaign.id, "admin-new")).toBe(false);
  });

  it("listCampaignOwners rejects a stranger and returns owners for an authorized actor", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.addOwner(campaign.id, owner.id);

    await expect(listCampaignOwners(campaign.id, stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    expect(await listCampaignOwners(campaign.id, owner, repository)).toEqual([
      { adminId: "admin-owner", name: "Owner Admin" },
    ]);
  });
});

describe("setCampaignPassword", () => {
  it("rejects a password shorter than 8 characters", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.addOwner(campaign.id, owner.id);

    await expect(setCampaignPassword(campaign.id, "short", owner, repository)).rejects.toMatchObject({
      code: "PASSWORD_TOO_SHORT",
    });
  });

  it("rejects a password that collides with a different active campaign", async () => {
    const repository = new FakeCampaignRepository();
    const other = await repository.create({ name: "Other", slug: "other", passwordHash: "scrypt:aa:bb" });
    await repository.updatePasswordHash(other.id, await hashPassword("shared-secret-2"));
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:cc:dd" });
    await repository.addOwner(campaign.id, owner.id);

    await expect(
      setCampaignPassword(campaign.id, "shared-secret-2", owner, repository),
    ).rejects.toMatchObject({ code: "PASSWORD_NOT_UNIQUE" });
  });

  it("allows re-saving a campaign's own current password (excluded from the collision check)", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.addOwner(campaign.id, owner.id);
    await repository.updatePasswordHash(campaign.id, await hashPassword("same-password-1"));

    await expect(setCampaignPassword(campaign.id, "same-password-1", owner, repository)).resolves.toBeUndefined();
  });

  it("updates the password hash on success", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.addOwner(campaign.id, owner.id);

    await setCampaignPassword(campaign.id, "new-password-123", owner, repository);

    const stored = repository.passwordHashes.get(campaign.id);
    expect(stored).toMatch(/^scrypt:/);
    expect(stored).not.toBe("scrypt:aa:bb");
  });
});

describe("findCampaignIdForVolunteerPassword", () => {
  it("returns the id of the active campaign whose password matches", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.updatePasswordHash(campaign.id, await hashPassword("volunteer-password-1"));

    expect(await findCampaignIdForVolunteerPassword("volunteer-password-1", repository)).toBe(campaign.id);
  });

  it("returns null when no active campaign's password matches", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb" });
    await repository.updatePasswordHash(campaign.id, await hashPassword("volunteer-password-1"));

    expect(await findCampaignIdForVolunteerPassword("wrong-password", repository)).toBeNull();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- campaigns-service.test.ts`
Expected: FAIL — `@/lib/campaigns/service` doesn't exist yet.

- [ ] **Step 3: Create `src/lib/campaigns/service.ts`**

```typescript
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import type { Campaign, CampaignOwner } from "@/lib/campaigns/domain";
import { slugify } from "@/lib/campaigns/domain";

export interface CampaignRepository {
  create(input: { name: string; slug: string; passwordHash: string }): Promise<Campaign>;
  findById(id: string): Promise<Campaign | null>;
  findBySlug(slug: string): Promise<Campaign | null>;
  listAll(): Promise<Campaign[]>;
  listForOwner(adminId: string): Promise<Campaign[]>;
  listOwners(campaignId: string): Promise<CampaignOwner[]>;
  isOwner(campaignId: string, adminId: string): Promise<boolean>;
  addOwner(campaignId: string, adminId: string): Promise<void>;
  removeOwner(campaignId: string, adminId: string): Promise<void>;
  updateName(campaignId: string, name: string): Promise<void>;
  updateCallScript(campaignId: string, callScript: string): Promise<void>;
  updatePasswordHash(campaignId: string, passwordHash: string): Promise<void>;
  listActivePasswordHashes(): Promise<Array<{ campaignId: string; passwordHash: string }>>;
}

export interface AdminActor {
  id: string;
  isSuperAdmin: boolean;
}

export type CampaignServiceErrorCode =
  | "INVALID_NAME"
  | "SLUG_UNAVAILABLE"
  | "PASSWORD_TOO_SHORT"
  | "PASSWORD_NOT_UNIQUE"
  | "CAMPAIGN_NOT_FOUND"
  | "NOT_AUTHORIZED";

export class CampaignServiceError extends Error {
  constructor(
    public readonly code: CampaignServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CampaignServiceError";
  }
}

const MIN_PASSWORD_LENGTH = 8;

async function hasPasswordCollision(
  password: string,
  repository: CampaignRepository,
  excludeCampaignId: string | null,
): Promise<boolean> {
  const hashes = await repository.listActivePasswordHashes();
  for (const entry of hashes) {
    if (entry.campaignId === excludeCampaignId) continue;
    if (await verifyPassword(password, entry.passwordHash)) return true;
  }
  return false;
}

function assertPasswordUsable(password: string) {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new CampaignServiceError(
      "PASSWORD_TOO_SHORT",
      `The volunteer password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
}

export interface CreateCampaignInput {
  name: string;
  volunteerPassword: string;
  ownerAdminIds: string[];
}

export async function createCampaign(
  input: CreateCampaignInput,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  if (!actor.isSuperAdmin) {
    throw new CampaignServiceError("NOT_AUTHORIZED", "Only a super-admin can create campaigns.");
  }
  const name = input.name.trim();
  if (!name) {
    throw new CampaignServiceError("INVALID_NAME", "Enter a campaign name.");
  }
  assertPasswordUsable(input.volunteerPassword);
  if (await hasPasswordCollision(input.volunteerPassword, repository, null)) {
    throw new CampaignServiceError(
      "PASSWORD_NOT_UNIQUE",
      "Another active campaign already uses that password. Choose a different one.",
    );
  }

  const baseSlug = slugify(name) || "campaign";
  let slug = baseSlug;
  let suffix = 2;
  while (await repository.findBySlug(slug)) {
    slug = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  const passwordHash = await hashPassword(input.volunteerPassword);
  const campaign = await repository.create({ name, slug, passwordHash });
  for (const adminId of input.ownerAdminIds) {
    await repository.addOwner(campaign.id, adminId);
  }
  return campaign;
}

async function assertCanManage(
  campaignId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  const campaign = await repository.findById(campaignId);
  if (!campaign) {
    throw new CampaignServiceError("CAMPAIGN_NOT_FOUND", "That campaign could not be found.");
  }
  if (actor.isSuperAdmin) return campaign;
  if (await repository.isOwner(campaignId, actor.id)) return campaign;
  throw new CampaignServiceError("NOT_AUTHORIZED", "You don't have access to this campaign.");
}

export async function getManagedCampaign(
  campaignId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  return assertCanManage(campaignId, actor, repository);
}

// Unlike getManagedCampaign, this performs no access check — it's for
// volunteer-facing pages, which trust the campaign id already verified and
// signed into the caller's session token rather than an admin's ownership.
export async function getCampaignOrThrow(
  campaignId: string,
  repository: CampaignRepository,
): Promise<Campaign> {
  const campaign = await repository.findById(campaignId);
  if (!campaign) {
    throw new CampaignServiceError("CAMPAIGN_NOT_FOUND", "That campaign could not be found.");
  }
  return campaign;
}

export async function listAccessibleCampaigns(
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<Campaign[]> {
  return actor.isSuperAdmin ? repository.listAll() : repository.listForOwner(actor.id);
}

export async function listCampaignOwners(
  campaignId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<CampaignOwner[]> {
  await assertCanManage(campaignId, actor, repository);
  return repository.listOwners(campaignId);
}

export async function renameCampaign(
  campaignId: string,
  name: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  const trimmed = name.trim();
  if (!trimmed) {
    throw new CampaignServiceError("INVALID_NAME", "Enter a campaign name.");
  }
  await repository.updateName(campaignId, trimmed);
}

export async function setCampaignCallScript(
  campaignId: string,
  callScript: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  await repository.updateCallScript(campaignId, callScript);
}

export async function setCampaignPassword(
  campaignId: string,
  newPassword: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  assertPasswordUsable(newPassword);
  if (await hasPasswordCollision(newPassword, repository, campaignId)) {
    throw new CampaignServiceError(
      "PASSWORD_NOT_UNIQUE",
      "Another active campaign already uses that password. Choose a different one.",
    );
  }
  await repository.updatePasswordHash(campaignId, await hashPassword(newPassword));
}

export async function addCampaignOwner(
  campaignId: string,
  adminId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  if (!actor.isSuperAdmin) {
    throw new CampaignServiceError("NOT_AUTHORIZED", "Only a super-admin can manage campaign owners.");
  }
  await assertCanManage(campaignId, actor, repository);
  await repository.addOwner(campaignId, adminId);
}

export async function removeCampaignOwner(
  campaignId: string,
  adminId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  if (!actor.isSuperAdmin) {
    throw new CampaignServiceError("NOT_AUTHORIZED", "Only a super-admin can manage campaign owners.");
  }
  await assertCanManage(campaignId, actor, repository);
  await repository.removeOwner(campaignId, adminId);
}

export async function findCampaignIdForVolunteerPassword(
  password: string,
  repository: CampaignRepository,
): Promise<string | null> {
  const hashes = await repository.listActivePasswordHashes();
  for (const entry of hashes) {
    if (await verifyPassword(password, entry.passwordHash)) {
      return entry.campaignId;
    }
  }
  return null;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- campaigns-service.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/campaigns/service.ts src/test/campaigns-service.test.ts
git commit -m "Add campaigns service: creation, access control, password uniqueness"
```

---

### Task 7: Campaigns Supabase repository

**Files:**
- Create: `src/lib/campaigns/supabase-repository.ts`
- Test: `src/test/campaigns-supabase-repository.test.ts`

**Interfaces:**
- Consumes: `CampaignRepository` from `@/lib/campaigns/service` (Task 6); `Campaign`, `CampaignOwner` from `@/lib/campaigns/domain` (Task 5); `createAdminSupabaseClient` from `@/lib/supabase/admin` (existing).
- Produces: `SupabaseCampaignRepository implements CampaignRepository`.

- [ ] **Step 1: Write the failing tests**

Create `src/test/campaigns-supabase-repository.test.ts`, following the mocking pattern in `src/test/contacts-supabase-repository.test.ts` and `src/test/admins.test.ts` (mock `createAdminSupabaseClient` to return a chainable object of `vi.fn()`s, import the module under test after `vi.mock`):

```typescript
import { beforeEach, describe, expect, it, vi } from "vitest";

const single = vi.fn();
const maybeSingle = vi.fn();
const order = vi.fn();
const eq = vi.fn();
const select = vi.fn();
const insert = vi.fn();
const update = vi.fn();
const del = vi.fn();
const upsert = vi.fn();
const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ from }),
}));

// SupabaseCampaignRepository must be imported after the mock above is
// registered so its module-level `createAdminSupabaseClient()` call picks up
// the mocked client.
const { SupabaseCampaignRepository } = await import("@/lib/campaigns/supabase-repository");

const campaignRow = {
  id: "campaign-1",
  name: "Spring Canvass",
  slug: "spring-canvass",
  call_script: "Hi, I'm calling on behalf of...",
  is_active: true,
  created_at: "2026-08-18T12:00:00.000Z",
  updated_at: "2026-08-18T12:00:00.000Z",
};

const expectedCampaign = {
  id: "campaign-1",
  name: "Spring Canvass",
  slug: "spring-canvass",
  callScript: "Hi, I'm calling on behalf of...",
  isActive: true,
  createdAt: "2026-08-18T12:00:00.000Z",
  updatedAt: "2026-08-18T12:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ select, insert, update, delete: del, upsert });
  select.mockReturnValue({ eq, order, single, maybeSingle });
  eq.mockReturnValue({ eq, maybeSingle, single });
  insert.mockReturnValue({ select });
  update.mockReturnValue({ eq });
  del.mockReturnValue({ eq });
});

describe("SupabaseCampaignRepository.create", () => {
  it("inserts and maps the returned row to a Campaign", async () => {
    single.mockResolvedValue({ data: campaignRow, error: null });
    const repository = new SupabaseCampaignRepository();

    const result = await repository.create({
      name: "Spring Canvass",
      slug: "spring-canvass",
      passwordHash: "scrypt:aa:bb",
    });

    expect(from).toHaveBeenCalledWith("campaigns");
    expect(insert).toHaveBeenCalledWith({
      name: "Spring Canvass",
      slug: "spring-canvass",
      volunteer_password_hash: "scrypt:aa:bb",
    });
    expect(result).toEqual(expectedCampaign);
  });

  it("throws when the insert returns an error", async () => {
    const dbError = new Error("boom");
    single.mockResolvedValue({ data: null, error: dbError });
    const repository = new SupabaseCampaignRepository();

    await expect(
      repository.create({ name: "x", slug: "x", passwordHash: "scrypt:aa:bb" }),
    ).rejects.toBe(dbError);
  });
});

describe("SupabaseCampaignRepository.findById / findBySlug", () => {
  it("returns null when no row matches", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    const repository = new SupabaseCampaignRepository();

    expect(await repository.findById("nope")).toBeNull();
    expect(await repository.findBySlug("nope")).toBeNull();
  });

  it("maps a found row", async () => {
    maybeSingle.mockResolvedValue({ data: campaignRow, error: null });
    const repository = new SupabaseCampaignRepository();

    expect(await repository.findById("campaign-1")).toEqual(expectedCampaign);
  });
});

describe("SupabaseCampaignRepository.listActivePasswordHashes", () => {
  it("maps rows to {campaignId, passwordHash}", async () => {
    order.mockResolvedValue({
      data: [{ id: "campaign-1", volunteer_password_hash: "scrypt:aa:bb" }],
      error: null,
    });
    eq.mockReturnValue({ order });
    const repository = new SupabaseCampaignRepository();

    const result = await repository.listActivePasswordHashes();

    expect(select).toHaveBeenCalledWith("id, volunteer_password_hash");
    expect(eq).toHaveBeenCalledWith("is_active", true);
    expect(result).toEqual([{ campaignId: "campaign-1", passwordHash: "scrypt:aa:bb" }]);
  });
});

describe("SupabaseCampaignRepository owners", () => {
  it("isOwner returns true when a row is found and false otherwise", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { admin_id: "admin-1" }, error: null });
    maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const repository = new SupabaseCampaignRepository();

    expect(await repository.isOwner("campaign-1", "admin-1")).toBe(true);
    expect(await repository.isOwner("campaign-1", "admin-2")).toBe(false);
  });

  it("addOwner upserts a campaign_owners row", async () => {
    upsert.mockResolvedValue({ error: null });
    const repository = new SupabaseCampaignRepository();

    await repository.addOwner("campaign-1", "admin-1");

    expect(from).toHaveBeenCalledWith("campaign_owners");
    expect(upsert).toHaveBeenCalledWith(
      { campaign_id: "campaign-1", admin_id: "admin-1" },
      { onConflict: "campaign_id,admin_id" },
    );
  });

  it("removeOwner deletes the matching campaign_owners row", async () => {
    eq.mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
    const repository = new SupabaseCampaignRepository();

    await repository.removeOwner("campaign-1", "admin-1");

    expect(from).toHaveBeenCalledWith("campaign_owners");
    expect(del).toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- campaigns-supabase-repository.test.ts`
Expected: FAIL — `@/lib/campaigns/supabase-repository` doesn't exist yet.

- [ ] **Step 3: Create `src/lib/campaigns/supabase-repository.ts`**

```typescript
import type { Campaign, CampaignOwner } from "@/lib/campaigns/domain";
import type { CampaignRepository } from "@/lib/campaigns/service";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

interface CampaignRow {
  id: string;
  name: string;
  slug: string;
  call_script: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

const CAMPAIGN_COLUMNS = "id, name, slug, call_script, is_active, created_at, updated_at";

function toCampaign(row: CampaignRow): Campaign {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    callScript: row.call_script,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SupabaseCampaignRepository implements CampaignRepository {
  private readonly admin = createAdminSupabaseClient();

  async create(input: { name: string; slug: string; passwordHash: string }): Promise<Campaign> {
    const { data, error } = await this.admin
      .from("campaigns")
      .insert({ name: input.name, slug: input.slug, volunteer_password_hash: input.passwordHash })
      .select(CAMPAIGN_COLUMNS)
      .single();
    if (error || !data) throw error || new Error("Campaign insert returned no record");
    return toCampaign(data as CampaignRow);
  }

  async findById(id: string): Promise<Campaign | null> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select(CAMPAIGN_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? toCampaign(data as CampaignRow) : null;
  }

  async findBySlug(slug: string): Promise<Campaign | null> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select(CAMPAIGN_COLUMNS)
      .eq("slug", slug)
      .maybeSingle();
    if (error) throw error;
    return data ? toCampaign(data as CampaignRow) : null;
  }

  async listAll(): Promise<Campaign[]> {
    const { data, error } = await this.admin.from("campaigns").select(CAMPAIGN_COLUMNS).order("name");
    if (error) throw error;
    return ((data || []) as CampaignRow[]).map(toCampaign);
  }

  async listForOwner(adminId: string): Promise<Campaign[]> {
    const { data, error } = await this.admin
      .from("campaign_owners")
      .select(`campaign:campaigns(${CAMPAIGN_COLUMNS})`)
      .eq("admin_id", adminId);
    if (error) throw error;
    return ((data || []) as unknown as Array<{ campaign: CampaignRow | null }>)
      .map((row) => row.campaign)
      .filter((row): row is CampaignRow => Boolean(row))
      .map(toCampaign)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listOwners(campaignId: string): Promise<CampaignOwner[]> {
    const { data, error } = await this.admin
      .from("campaign_owners")
      .select("admin_id, admin:admins(name)")
      .eq("campaign_id", campaignId);
    if (error) throw error;
    return ((data || []) as unknown as Array<{ admin_id: string; admin: { name: string } | null }>).map(
      (row) => ({ adminId: row.admin_id, name: row.admin?.name || "" }),
    );
  }

  async isOwner(campaignId: string, adminId: string): Promise<boolean> {
    const { data, error } = await this.admin
      .from("campaign_owners")
      .select("admin_id")
      .eq("campaign_id", campaignId)
      .eq("admin_id", adminId)
      .maybeSingle();
    if (error) throw error;
    return Boolean(data);
  }

  async addOwner(campaignId: string, adminId: string): Promise<void> {
    const { error } = await this.admin
      .from("campaign_owners")
      .upsert({ campaign_id: campaignId, admin_id: adminId }, { onConflict: "campaign_id,admin_id" });
    if (error) throw error;
  }

  async removeOwner(campaignId: string, adminId: string): Promise<void> {
    const { error } = await this.admin
      .from("campaign_owners")
      .delete()
      .eq("campaign_id", campaignId)
      .eq("admin_id", adminId);
    if (error) throw error;
  }

  async updateName(campaignId: string, name: string): Promise<void> {
    const { error } = await this.admin.from("campaigns").update({ name }).eq("id", campaignId);
    if (error) throw error;
  }

  async updateCallScript(campaignId: string, callScript: string): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ call_script: callScript })
      .eq("id", campaignId);
    if (error) throw error;
  }

  async updatePasswordHash(campaignId: string, passwordHash: string): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ volunteer_password_hash: passwordHash })
      .eq("id", campaignId);
    if (error) throw error;
  }

  async listActivePasswordHashes(): Promise<Array<{ campaignId: string; passwordHash: string }>> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select("id, volunteer_password_hash")
      .eq("is_active", true)
      .order("id");
    if (error) throw error;
    return ((data || []) as Array<{ id: string; volunteer_password_hash: string }>).map((row) => ({
      campaignId: row.id,
      passwordHash: row.volunteer_password_hash,
    }));
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- campaigns-supabase-repository.test.ts`
Expected: PASS. If the `listActivePasswordHashes` test fails because the mock chain doesn't resolve through `order`, double check the `eq.mockReturnValue({ order })` override in that specific `it` block is applied before the repository call (it must run after the shared `beforeEach`, which is why it's set again inside that test).

- [ ] **Step 5: Commit**

```bash
git add src/lib/campaigns/supabase-repository.ts src/test/campaigns-supabase-repository.test.ts
git commit -m "Add SupabaseCampaignRepository"
```

---

### Task 8: Campaign voicemail storage helpers

**Files:**
- Create: `src/lib/campaigns/voicemail.ts`

**Interfaces:**
- Consumes: `createAdminSupabaseClient` from `@/lib/supabase/admin`, `getServerConfig` from `@/lib/config` (Task 4).
- Produces: `voicemailObjectPath(campaignId): string`, `hasCampaignVoicemail(campaignId): Promise<boolean>`, `createCampaignVoicemailSignedUrl(campaignId): Promise<string | null>`, `uploadCampaignVoicemail(campaignId, file: Blob): Promise<void>`.

This wraps Supabase Storage calls the same way `SupabaseContactRepository`/`SupabaseCallRepository` wrap Postgres calls — no existing test file in this repo unit-tests Storage-backed code directly (the old inline `admin.storage.from(...).createSignedUrl(...)` call in `src/app/api/calls/[id]/voicemail/route.ts` wasn't unit tested either), so this task has no dedicated test file; it's exercised indirectly once Tasks 16, 19, and 23 wire it in, and directly by the manual verification pass in Task 28.

- [ ] **Step 1: Create `src/lib/campaigns/voicemail.ts`**

```typescript
import { getServerConfig } from "@/lib/config";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export function voicemailObjectPath(campaignId: string): string {
  return `${campaignId}.mp3`;
}

export async function hasCampaignVoicemail(campaignId: string): Promise<boolean> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const objectPath = voicemailObjectPath(campaignId);
  const { data, error } = await supabase.storage.from(voicemailBucket).list("", { search: objectPath });
  if (error) return false;
  return (data || []).some((file) => file.name === objectPath);
}

export async function createCampaignVoicemailSignedUrl(campaignId: string): Promise<string | null> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const { data, error } = await supabase.storage
    .from(voicemailBucket)
    .createSignedUrl(voicemailObjectPath(campaignId), 600);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export async function uploadCampaignVoicemail(campaignId: string, file: Blob): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const { error } = await supabase.storage
    .from(voicemailBucket)
    .upload(voicemailObjectPath(campaignId), file, { contentType: "audio/mpeg", upsert: true });
  if (error) throw new Error(`Failed to upload voicemail: ${error.message}`);
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: no new errors from this file.

- [ ] **Step 3: Commit**

```bash
git add src/lib/campaigns/voicemail.ts
git commit -m "Add per-campaign voicemail storage helpers"
```

---

## Phase 4 — Login rewrite

### Task 9: Login route resolves campaign passwords

**Files:**
- Modify: `src/app/api/auth/login/route.ts`
- Modify: `src/test/auth-login.test.ts`

**Interfaces:**
- Consumes: `findAdminByName` from `@/lib/auth/admins` (Task 3); `verifyPassword` from `@/lib/auth/password` (existing); `createSessionToken`, `SESSION_COOKIE_NAME`, `SessionRole` from `@/lib/auth/session` (Task 2); `findCampaignIdForVolunteerPassword` from `@/lib/campaigns/service` (Task 6); `SupabaseCampaignRepository` from `@/lib/campaigns/supabase-repository` (Task 7).

- [ ] **Step 1: Write the failing tests**

Replace `src/test/auth-login.test.ts` in full:

```typescript
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@/lib/auth/password";
import { verifySessionToken } from "@/lib/auth/session";

const findAdminByName = vi.fn();
const findCampaignIdForVolunteerPassword = vi.fn();

vi.mock("@/lib/auth/admins", () => ({
  findAdminByName,
}));

vi.mock("@/lib/campaigns/service", () => ({
  findCampaignIdForVolunteerPassword,
}));

vi.mock("@/lib/campaigns/supabase-repository", () => ({
  SupabaseCampaignRepository: class {},
}));

const { POST } = await import("@/app/api/auth/login/route");

const campaignId = "55555555-5555-4555-8555-555555555555";

function loginRequest(body: unknown) {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    findAdminByName.mockResolvedValue(null);
    findCampaignIdForVolunteerPassword.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("sets a signed session cookie carrying the volunteer's name, role, and campaign", async () => {
    findCampaignIdForVolunteerPassword.mockResolvedValue(campaignId);

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "Jamie Rivera" }),
    );

    expect(response.status).toBe(200);
    const cookie = response.cookies.get("dialer_session");
    expect(cookie).toBeDefined();
    expect(verifySessionToken("test-session-secret", cookie!.value)).toEqual({
      sessionId: expect.any(String),
      name: "Jamie Rivera",
      role: "volunteer",
      campaignId,
    });
  });

  it("trims whitespace from the submitted name", async () => {
    findCampaignIdForVolunteerPassword.mockResolvedValue(campaignId);

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "  Jamie Rivera  " }),
    );

    const cookie = response.cookies.get("dialer_session");
    expect(verifySessionToken("test-session-secret", cookie!.value)?.name).toBe("Jamie Rivera");
  });

  it("rejects a password that matches no admin and no active campaign", async () => {
    const response = await POST(loginRequest({ password: "wrong-password", name: "Jamie Rivera" }));

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects a missing password", async () => {
    const response = await POST(loginRequest({ name: "Jamie Rivera" }));

    expect(response.status).toBe(401);
  });

  it("rejects a missing name", async () => {
    const response = await POST(loginRequest({ password: "correct-horse-battery-staple" }));

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects a blank name", async () => {
    const response = await POST(loginRequest({ password: "correct-horse-battery-staple", name: "   " }));

    expect(response.status).toBe(401);
  });

  it("signs in as an admin when the name matches an admin row and the password matches that admin's hash", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
      isSuperAdmin: false,
    });

    const response = await POST(loginRequest({ password: "smallcat", name: "Will" }));

    expect(response.status).toBe(200);
    const cookie = response.cookies.get("dialer_session");
    expect(verifySessionToken("test-session-secret", cookie!.value)).toEqual({
      sessionId: expect.any(String),
      name: "Will",
      role: "admin",
      campaignId: null,
    });
    expect(findCampaignIdForVolunteerPassword).not.toHaveBeenCalled();
  });

  it("rejects a campaign password for a name that belongs to an admin", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
      isSuperAdmin: false,
    });
    findCampaignIdForVolunteerPassword.mockResolvedValue(campaignId);

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "Will" }),
    );

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects an admin's wrong password without falling back to a campaign password", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
      isSuperAdmin: false,
    });

    const response = await POST(loginRequest({ password: "wrong-password", name: "Will" }));

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
    expect(findCampaignIdForVolunteerPassword).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- auth-login.test.ts`
Expected: FAIL — the route still reads `getAuthConfig().dialerPassword`, which Task 4 removed, so every request throws.

- [ ] **Step 3: Rewrite `src/app/api/auth/login/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { findAdminByName } from "@/lib/auth/admins";
import { verifyPassword } from "@/lib/auth/password";
import { createSessionToken, SESSION_COOKIE_NAME, type SessionRole } from "@/lib/auth/session";
import { findCampaignIdForVolunteerPassword } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | { password?: unknown; name?: unknown }
    | null;
  const password = typeof body?.password === "string" ? body.password : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";

  if (!name) {
    return NextResponse.json({ error: "Enter your name." }, { status: 401 });
  }
  if (!password) {
    return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
  }

  // A name that matches an admin row is checked only against that admin's own
  // password — it never falls back to a campaign password, since that would
  // let anyone sign in as that admin's identity.
  const admin = await findAdminByName(name);
  let role: SessionRole;
  let campaignId: string | null;

  if (admin) {
    if (!(await verifyPassword(password, admin.passwordHash))) {
      return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
    }
    role = "admin";
    campaignId = null;
  } else {
    const matchedCampaignId = await findCampaignIdForVolunteerPassword(
      password,
      new SupabaseCampaignRepository(),
    );
    if (!matchedCampaignId) {
      return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
    }
    role = "volunteer";
    campaignId = matchedCampaignId;
  }

  const { token, maxAgeSeconds } = createSessionToken(name, role, campaignId);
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

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- auth-login.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/app/api/auth/login/route.ts src/test/auth-login.test.ts
git commit -m "Resolve volunteer logins against per-campaign passwords"
```

---

## Phase 5 — Contacts & Calls campaign scoping

### Task 10: Contacts service — claimNextContact scoped to a campaign, getContactStats

**Files:**
- Modify: `src/lib/contacts/service.ts`
- Modify: `src/test/contacts-service.test.ts`

**Interfaces:**
- Produces: `claimNextContact(volunteerName, campaignId, repository): Promise<Contact | null>` (signature gains `campaignId`); `ContactRepository.claimNext(volunteerName, campaignId): Promise<Contact | null>` and new `ContactRepository.countByCampaign(campaignId): Promise<{ total: number; contacted: number }>`; `getContactStats(campaignId, repository): Promise<{ total: number; contacted: number }>`.
- Unchanged: `submitInteraction`, `skipContact`, `listSupportLevels` signatures — `contact_interactions.campaign_id` is stamped by the database trigger from Task 1 rather than passed through the app layer, and `skipContact`'s existing `claimed_by`+`contacted` guard is already campaign-safe since a contact can only ever be claimed within the campaign `claimNext` scoped it to.

- [ ] **Step 1: Update the failing tests**

In `src/test/contacts-service.test.ts`, update the `FakeContactRepository` and the `claimNextContact` tests. Add `countByCampaign` to the fake and add `campaignId` capture to `claimNext`:

```typescript
class FakeContactRepository implements ContactRepository {
  claimResult: Contact | null = baseContact;
  claimCalls: Array<{ volunteerName: string; campaignId: string }> = [];
  supportLevels: SupportLevelOption[] = [{ label: "Strong supporter", qomonOptionId: 9 }];
  inserted: Array<Parameters<ContactRepository["insertInteraction"]>[0]> = [];
  released: Array<{ contactId: string; volunteerName: string }> = [];
  releaseError: Error | null = null;
  stats = { total: 0, contacted: 0 };

  async claimNext(volunteerName: string, campaignId: string): Promise<Contact | null> {
    this.claimCalls.push({ volunteerName, campaignId });
    return this.claimResult;
  }

  async countByCampaign(): Promise<{ total: number; contacted: number }> {
    return this.stats;
  }

  // ...insertInteraction, listActiveSupportLevels, releaseContact unchanged...
}
```

(Keep the existing `insertInteraction`, `listActiveSupportLevels`, `releaseContact` method bodies exactly as they are today.)

Replace the `describe("claimNextContact", ...)` block:

```typescript
describe("claimNextContact", () => {
  it("returns the repository's claimed contact and passes the campaign id through", async () => {
    const repository = new FakeContactRepository();
    const result = await claimNextContact("Jamie Rivera", "campaign-1", repository);
    expect(result).toEqual(baseContact);
    expect(repository.claimCalls).toEqual([{ volunteerName: "Jamie Rivera", campaignId: "campaign-1" }]);
  });

  it("returns null when no contact is available", async () => {
    const repository = new FakeContactRepository();
    repository.claimResult = null;
    const result = await claimNextContact("Jamie Rivera", "campaign-1", repository);
    expect(result).toBeNull();
  });
});

describe("getContactStats", () => {
  it("returns the repository's counts", async () => {
    const repository = new FakeContactRepository();
    repository.stats = { total: 40, contacted: 12 };
    expect(await getContactStats("campaign-1", repository)).toEqual({ total: 40, contacted: 12 });
  });
});
```

Update the import line at the top of the file to add `getContactStats`:

```typescript
import {
  claimNextContact,
  getContactStats,
  listSupportLevels,
  skipContact,
  submitInteraction,
  type ContactRepository,
  type SupportLevelOption,
} from "@/lib/contacts/service";
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- contacts-service.test.ts`
Expected: FAIL — `claimNextContact` still takes 2 args, `getContactStats` doesn't exist, `ContactRepository` has no `countByCampaign`.

- [ ] **Step 3: Edit `src/lib/contacts/service.ts`**

Add `countByCampaign` to the `ContactRepository` interface:

```typescript
export interface ContactRepository {
  claimNext(volunteerName: string, campaignId: string): Promise<Contact | null>;
  insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
    updateNeeded: boolean;
    updateNeededNotes: string | null;
    dataTeamNotes: string | null;
  }): Promise<ContactInteraction>;
  listActiveSupportLevels(): Promise<SupportLevelOption[]>;
  releaseContact(contactId: string, volunteerName: string): Promise<void>;
  countByCampaign(campaignId: string): Promise<{ total: number; contacted: number }>;
}
```

Update `claimNextContact` and add `getContactStats` (keep every other function — `submitInteraction`, `skipContact`, `listSupportLevels`, `ContactServiceError`, `UUID_PATTERN` — exactly as they are today):

```typescript
export async function claimNextContact(
  volunteerName: string,
  campaignId: string,
  repository: ContactRepository,
): Promise<Contact | null> {
  return repository.claimNext(volunteerName, campaignId);
}
```

```typescript
export async function getContactStats(
  campaignId: string,
  repository: ContactRepository,
): Promise<{ total: number; contacted: number }> {
  return repository.countByCampaign(campaignId);
}
```

(Add `getContactStats` after `listSupportLevels` in the file, keeping `skipContact` last as it is today.)

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- contacts-service.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/contacts/service.ts src/test/contacts-service.test.ts
git commit -m "Scope claimNextContact to a campaign and add getContactStats"
```

---

### Task 11: Contacts Supabase repository — campaign_id wiring

**Files:**
- Modify: `src/lib/contacts/supabase-repository.ts`
- Modify: `src/test/contacts-supabase-repository.test.ts`

**Interfaces:**
- Produces: `SupabaseContactRepository.claimNext(volunteerName, campaignId)` calling `claim_next_contact` with `p_campaign_id`; new `SupabaseContactRepository.countByCampaign(campaignId)`.
- `insertInteraction` and `releaseContact` are unchanged — no code in this file needs to touch `campaign_id` for interactions (stamped by the Task 1 trigger).

- [ ] **Step 1: Update the failing tests**

In `src/test/contacts-supabase-repository.test.ts`, the top-of-file mock currently only exposes `rpc`:

```typescript
const rpc = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ rpc }),
}));
```

`countByCampaign` needs a `.from(...)` chain too, so extend it to expose both, following the same chainable-mock shape as `src/test/campaigns-supabase-repository.test.ts` from Task 7:

```typescript
const rpc = vi.fn();
const eq = vi.fn();
const select = vi.fn();
const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ rpc, from }),
}));
```

Add a `beforeEach` right after the existing dynamic import line (`const { SupabaseContactRepository, publicContact } = await import(...)`) to reset and wire the new chain:

```typescript
beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ select });
  select.mockReturnValue({ eq });
});
```

Then update the two `claimNext` calls and their `rpc` assertions to pass a campaign id:

```typescript
describe("SupabaseContactRepository.claimNext", () => {
  it("maps a claimed contact row to a Contact", async () => {
    rpc.mockResolvedValue({ data: [contactRow], error: null });
    const repository = new SupabaseContactRepository();

    const result = await repository.claimNext("Jamie Rivera", "campaign-1");

    expect(rpc).toHaveBeenCalledWith("claim_next_contact", {
      p_campaign_id: "campaign-1",
      p_volunteer_name: "Jamie Rivera",
    });
    expect(result).toEqual({
      id: contactRow.id,
      qomonId: 555,
      firstName: "Alex",
      lastName: "Chen",
      phoneE164: "+14165550198",
      totalDonations: 120,
      memberStatus: "Member",
      preferredLanguage: "French",
      city: "Kitchener",
      riding: "Kitchener Centre",
      province: "ON",
      tags: ["Board Member"],
      contacted: true,
      contactedAt: "2026-08-18T12:00:00.000Z",
      claimedBy: "Jamie Rivera",
      claimedAt: "2026-08-18T12:00:00.000Z",
    });
  });

  it("returns null when the RPC reports no rows", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext("Jamie Rivera", "campaign-1")).toBeNull();
  });

  it("returns null when the RPC reports a bare null result", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext("Jamie Rivera", "campaign-1")).toBeNull();
  });

  it("returns null (not a null-field Contact) when PostgREST materializes the empty NULL composite as an all-null row", async () => {
    rpc.mockResolvedValue({ data: [allNullRow], error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext("Jamie Rivera", "campaign-1")).toBeNull();
  });

  it("throws when the RPC returns an error", async () => {
    const rpcError = new Error("connection reset");
    rpc.mockResolvedValue({ data: null, error: rpcError });
    const repository = new SupabaseContactRepository();

    await expect(repository.claimNext("Jamie Rivera", "campaign-1")).rejects.toBe(rpcError);
  });
});

describe("SupabaseContactRepository.countByCampaign", () => {
  it("returns total and contacted counts for the campaign", async () => {
    // The "total" query awaits a single .eq(...) call directly; the
    // "contacted" query chains a second .eq(...) on top of the first, so
    // the two calls to the shared `eq` mock need different return shapes —
    // the first resolves directly (thenable), the second returns a further
    // chainable object whose own `.eq` is what actually resolves.
    const contactedEq = vi.fn().mockResolvedValue({ count: 12, error: null });
    eq.mockReturnValueOnce(Promise.resolve({ count: 40, error: null }));
    eq.mockReturnValueOnce({ eq: contactedEq });

    const repository = new SupabaseContactRepository();
    const result = await repository.countByCampaign("campaign-1");

    expect(from).toHaveBeenCalledWith("contacts");
    expect(select).toHaveBeenCalledWith("id", { count: "exact", head: true });
    expect(eq).toHaveBeenNthCalledWith(1, "campaign_id", "campaign-1");
    expect(eq).toHaveBeenNthCalledWith(2, "campaign_id", "campaign-1");
    expect(contactedEq).toHaveBeenCalledWith("contacted", true);
    expect(result).toEqual({ total: 40, contacted: 12 });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- contacts-supabase-repository.test.ts`
Expected: FAIL — `claimNext` still takes one argument and calls the RPC without `p_campaign_id`; `countByCampaign` doesn't exist.

- [ ] **Step 3: Edit `src/lib/contacts/supabase-repository.ts`**

Update `claimNext` and add `countByCampaign` inside the `SupabaseContactRepository` class (leave `insertInteraction`, `releaseContact`, `listActiveSupportLevels` untouched):

```typescript
  async claimNext(volunteerName: string, campaignId: string): Promise<Contact | null> {
    const { data, error } = await this.admin.rpc("claim_next_contact", {
      p_campaign_id: campaignId,
      p_volunteer_name: volunteerName,
    });
    if (error) throw error;
    const row = firstRow<ContactRow>(data);
    // claim_next_contact is declared `returns public.contacts` (a composite type). When the
    // contact pool is exhausted, plpgsql returns a NULL composite; PostgREST executes
    // composite-returning RPCs as `SELECT * FROM fn(...)`, which for a NULL composite can
    // materialize as one row of all-NULL columns rather than zero rows. That row is truthy, so
    // firstRow()'s `|| null` check alone would not catch it and toContact() would build a
    // Contact with every field null. Guard explicitly on a real id so the empty-queue case
    // always returns null here, regardless of which shape PostgREST chose to send.
    return row && row.id ? toContact(row) : null;
  }
```

```typescript
  async countByCampaign(campaignId: string): Promise<{ total: number; contacted: number }> {
    const { count: total, error: totalError } = await this.admin
      .from("contacts")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId);
    if (totalError) throw totalError;

    const { count: contacted, error: contactedError } = await this.admin
      .from("contacts")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId)
      .eq("contacted", true);
    if (contactedError) throw contactedError;

    return { total: total ?? 0, contacted: contacted ?? 0 };
  }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- contacts-supabase-repository.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/contacts/supabase-repository.ts src/test/contacts-supabase-repository.test.ts
git commit -m "Scope contact claiming to a campaign and add countByCampaign"
```

---

### Task 12: Calls domain/service — campaignId threaded via VolunteerSession

**Files:**
- Modify: `src/lib/calls/service.ts`
- Modify: `src/test/call-service.test.ts`

**Interfaces:**
- Consumes: `VolunteerSession` from `@/lib/auth/session` (Task 2).
- Produces: `CreateCallInput.user: VolunteerSession` (was `Session`); `ReserveCallInput` gains `campaignId: string`; `CallRepository.reserve` receives `campaignId`.
- `CallSession` (domain) is unchanged — nothing downstream needs `campaignId` on an already-reserved call, only at reservation time.

- [ ] **Step 1: Update the failing tests**

In `src/test/call-service.test.ts`, update `MemoryRepository` to record the `campaignId` it receives, and update the two tests that construct a `user` object to include `campaignId`:

Add a `reservedInputs` array to `MemoryRepository` and push to it inside `reserve`:

```typescript
class MemoryRepository implements CallRepository {
  sessions = new Map<string, CallSession>();
  idempotency = new Map<string, string>();
  reserveCount = 0;
  reservedInputs: ReserveCallInput[] = [];

  async reserve(input: ReserveCallInput): Promise<CallSession> {
    this.reserveCount += 1;
    this.reservedInputs.push(input);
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

  // ...rest of the class unchanged...
}
```

Update the two `user: { id: ..., name: ..., role: "volunteer" as const }` fixtures (in "rejects a malformed contact id..." and "returns the existing reservation..." tests) to include `campaignId`:

```typescript
          user: {
            id: baseSession.userId,
            name: "Jamie Rivera",
            role: "volunteer" as const,
            campaignId: "campaign-1",
          },
```

Add one new test at the end of the `describe("call orchestration", ...)` block, right after the "returns the existing reservation for a repeated idempotency key" test:

```typescript
  it("passes the volunteer's campaign id through to the repository", async () => {
    const repository = new MemoryRepository();

    await createCallSession(
      {
        contactId,
        idempotencyKey: "33333333-3333-4333-8333-333333333333",
        user: { id: baseSession.userId, name: "Jamie Rivera", role: "volunteer" as const, campaignId: "campaign-9" },
        globalCallLimit: 20,
      },
      repository,
    );

    expect(repository.reservedInputs[0].campaignId).toBe("campaign-9");
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- call-service.test.ts`
Expected: FAIL — TypeScript will reject `user` fixtures missing `campaignId` (once `CreateCallInput.user` is typed as `VolunteerSession` in Step 3) and the new test's assertion has nothing to check yet.

- [ ] **Step 3: Edit `src/lib/calls/service.ts`**

Change the `import` line and `ReserveCallInput`/`CreateCallInput` interfaces, and thread `campaignId` through `createCallSession`:

```typescript
import type { VolunteerSession } from "@/lib/auth/session";
import {
  canTransition,
  type CallPatch,
  type CallSession,
  type CallStatus,
} from "@/lib/calls/domain";

export interface ReserveCallInput {
  userId: string;
  volunteerName: string;
  contactId: string;
  campaignId: string;
  idempotencyKey: string;
  globalCallLimit: number;
}

export interface CreateCallInput {
  contactId: string;
  idempotencyKey: string;
  user: VolunteerSession;
  globalCallLimit: number;
}
```

```typescript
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
    campaignId: input.user.campaignId,
    idempotencyKey: input.idempotencyKey,
    globalCallLimit: input.globalCallLimit,
  });
}
```

(Leave `CallRepository`, `VoiceProvider`, `CallServiceError`, `getOwnedCall`, `startRecipientLeg`, `hangUpOwnedCall`, `leaveVoicemailOwnedCall` exactly as they are today.)

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- call-service.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/calls/service.ts src/test/call-service.test.ts
git commit -m "Thread the volunteer's campaign id through call reservation"
```

---

### Task 13: Calls Supabase repository — p_campaign_id wiring

**Files:**
- Modify: `src/lib/calls/supabase-repository.ts`

**Interfaces:**
- Produces: `SupabaseCallRepository.reserve` passes `p_campaign_id: input.campaignId` to the `reserve_call_session` RPC.

No dedicated repository test file exists for `src/lib/calls/supabase-repository.ts` today (confirmed — `src/test/` has no `calls-supabase-repository.test.ts`; it's exercised indirectly through route-level behavior and the service-level `call-service.test.ts`). This task follows that convention.

- [ ] **Step 1: Edit `src/lib/calls/supabase-repository.ts`**

In `SupabaseCallRepository.reserve`, add `p_campaign_id`:

```typescript
  async reserve(input: ReserveCallInput): Promise<CallSession> {
    const { data, error } = await this.admin.rpc("reserve_call_session", {
      p_user_id: input.userId,
      p_volunteer_name: input.volunteerName,
      p_contact_id: input.contactId,
      p_campaign_id: input.campaignId,
      p_idempotency_key: input.idempotencyKey,
      p_global_call_limit: input.globalCallLimit,
    });
    const row = firstRow(data);
    if (error || !row) throw error || new Error("Call reservation returned no record");
    return toSession(row);
  }
```

(Leave everything else in the file unchanged.)

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: no errors from this file (it now satisfies `CallRepository.reserve`'s `ReserveCallInput` shape from Task 12).

- [ ] **Step 3: Commit**

```bash
git add src/lib/calls/supabase-repository.ts
git commit -m "Pass the campaign id to reserve_call_session"
```

---

### Task 14: http-error.ts handles CampaignServiceError and CONTACT_CAMPAIGN_MISMATCH

**Files:**
- Modify: `src/lib/http-error.ts`

**Interfaces:**
- Consumes: `CampaignServiceError` from `@/lib/campaigns/service` (Task 6).

No dedicated test file exists for `src/lib/http-error.ts` today — it's exercised indirectly through the route tests that call `safeErrorResponse`. This task follows that convention; the new branches are exercised by Task 20's admin-campaign-route tests and indirectly by the `CONTACT_CAMPAIGN_MISMATCH` path whenever `reserve_call_session` rejects a mismatched contact.

- [ ] **Step 1: Edit `src/lib/http-error.ts`**

```typescript
import { AuthorizationError } from "@/lib/auth/session";
import { CallServiceError } from "@/lib/calls/service";
import { CampaignServiceError } from "@/lib/campaigns/service";
import { ContactServiceError } from "@/lib/contacts/service";

export function safeErrorResponse(error: unknown): Response {
  if (error instanceof AuthorizationError) {
    return Response.json({ error: error.message }, { status: 401 });
  }
  if (error instanceof CallServiceError) {
    const status = error.code === "CALL_NOT_FOUND" ? 404 : error.code === "CALL_NOT_READY" ? 409 : 400;
    return Response.json({ error: error.message }, { status });
  }
  if (error instanceof ContactServiceError) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof CampaignServiceError) {
    const status =
      error.code === "NOT_AUTHORIZED" ? 403 : error.code === "CAMPAIGN_NOT_FOUND" ? 404 : 400;
    return Response.json({ error: error.message }, { status });
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = String(error.message);
    if (message.includes("USER_ALREADY_ACTIVE")) {
      return Response.json({ error: "Finish your current call before starting another." }, { status: 409 });
    }
    if (message.includes("GLOBAL_CALL_LIMIT")) {
      return Response.json({ error: "All call lines are currently in use. Try again shortly." }, { status: 409 });
    }
    if (message.includes("CONTACT_NOT_FOUND") || message.includes("CONTACT_CAMPAIGN_MISMATCH")) {
      return Response.json({ error: "That contact is no longer available." }, { status: 404 });
    }
  }
  return Response.json({ error: "The call desk could not complete that request." }, { status: 500 });
}
```

- [ ] **Step 2: Run the full test suite**

Run: `npm test`
Expected: no failures introduced by this change (routes using `safeErrorResponse` are covered by their own tests).

- [ ] **Step 3: Commit**

```bash
git add src/lib/http-error.ts
git commit -m "Translate CampaignServiceError and CONTACT_CAMPAIGN_MISMATCH to HTTP responses"
```

---

## Phase 6 — API routes

### Task 15: Contacts routes require a volunteer session and thread campaignId

**Files:**
- Modify: `src/app/api/contacts/next/route.ts`
- Modify: `src/app/api/contacts/[id]/skip/route.ts`
- Modify: `src/app/api/contacts/[id]/interactions/route.ts`
- Modify: `src/app/api/contacts/support-levels/route.ts`

**Interfaces:**
- Consumes: `requireVolunteerSession` from `@/lib/auth/session` (Task 2); `claimNextContact` from `@/lib/contacts/service` (Task 10, now takes `campaignId`).

These four routes only ever make sense for a volunteer mid-call-desk-session — swapping `requireSession` for `requireVolunteerSession` enforces "admins don't dial" at every one of them, not just `/dialer` itself. Only `contacts/next/route.ts` needs an actual `campaignId` value threaded into a call (`skip`, `interactions`, and `support-levels` don't take a `campaignId` parameter — see Task 10's note that `skipContact`/`submitInteraction`/`listSupportLevels` are unaffected).

No test files exist today for these four routes individually (confirmed — no `contacts-next.test.ts`, `contacts-skip.test.ts`, etc. in `src/test/`; they're covered by `src/test/dialer.test.tsx`'s component-level fetch mocking instead). This task follows that convention and is verified by Task 18/19's dialer test updates plus the manual pass in Task 28.

- [ ] **Step 1: Edit `src/app/api/contacts/next/route.ts`**

```typescript
import { requireVolunteerSession } from "@/lib/auth/session";
import { claimNextContact } from "@/lib/contacts/service";
import { publicContact, SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST() {
  try {
    const user = await requireVolunteerSession();
    const contact = await claimNextContact(user.name, user.campaignId, new SupabaseContactRepository());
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

- [ ] **Step 2: Edit `src/app/api/contacts/[id]/skip/route.ts`**

```typescript
import { requireVolunteerSession } from "@/lib/auth/session";
import { skipContact } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireVolunteerSession();
    const { id } = await params;
    await skipContact(id, user.name, new SupabaseContactRepository());
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 3: Edit `src/app/api/contacts/[id]/interactions/route.ts`**

Change only the import and the `requireSession()` call at the top (leave the rest of the handler — body parsing, `submitInteraction` call, the `after(...)` Qomon sync block — exactly as it is today):

```typescript
import { after } from "next/server";
import { requireVolunteerSession } from "@/lib/auth/session";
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
    const user = await requireVolunteerSession();
    // ...unchanged body-parsing and submitInteraction call below, still using user.name...
```

- [ ] **Step 4: Edit `src/app/api/contacts/support-levels/route.ts`**

```typescript
import { requireVolunteerSession } from "@/lib/auth/session";
import { listSupportLevels } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function GET() {
  try {
    await requireVolunteerSession();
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

- [ ] **Step 5: Typecheck and run the full test suite**

Run: `npm run typecheck && npm test`
Expected: typecheck passes; `dialer.test.tsx` will still be red until Tasks 17–19 land (it currently renders `<Dialer>` without the new required `callScript`/`voicemailAvailable` props) — that's expected at this point in the plan.

- [ ] **Step 6: Commit**

```bash
git add src/app/api/contacts
git commit -m "Require a volunteer session on every contact-facing route"
```

---

### Task 16: Calls routes require a volunteer session; voicemail route uses the campaign's recording

**Files:**
- Modify: `src/app/api/calls/route.ts`
- Modify: `src/app/api/calls/[id]/dial/route.ts`
- Modify: `src/app/api/calls/[id]/hangup/route.ts`
- Modify: `src/app/api/calls/[id]/token/route.ts`
- Modify: `src/app/api/calls/[id]/route.ts`
- Modify: `src/app/api/calls/[id]/voicemail/route.ts`

**Interfaces:**
- Consumes: `requireVolunteerSession` from `@/lib/auth/session` (Task 2); `createCallSession` from `@/lib/calls/service` (Task 12, now expects `user: VolunteerSession`); `createCampaignVoicemailSignedUrl` from `@/lib/campaigns/voicemail` (Task 8).

Like Task 15, five of these six routes only swap `requireSession` for `requireVolunteerSession` with no other change — `dial`, `hangup`, `token`, and the `GET` route operate purely on an already-reserved call by id + `userId`, which doesn't depend on campaign scoping (the campaign was already verified at reservation time in `reserve_call_session`). Only `POST /api/calls` (reservation) and `POST /api/calls/[id]/voicemail` change behavior.

- [ ] **Step 1: Edit `src/app/api/calls/route.ts`**

```typescript
import { requireVolunteerSession } from "@/lib/auth/session";
import { createCallSession } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { safeErrorResponse } from "@/lib/http-error";
import { createVoiceToken } from "@/lib/twilio/token";

export async function POST(request: Request) {
  try {
    const user = await requireVolunteerSession();
    const body = (await request.json().catch(() => null)) as
      | { contactId?: unknown; idempotencyKey?: unknown }
      | null;
    const contactId = typeof body?.contactId === "string" ? body.contactId : "";
    const idempotencyKey = typeof body?.idempotencyKey === "string" ? body.idempotencyKey : "";
    const { maxConcurrentCalls } = getServerConfig();
    const repository = new SupabaseCallRepository();
    const session = await createCallSession(
      { contactId, idempotencyKey, user, globalCallLimit: maxConcurrentCalls },
      repository,
    );

    return Response.json(
      { call: publicCall(session), token: createVoiceToken(user.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 2: Edit `src/app/api/calls/[id]/dial/route.ts`, `hangup/route.ts`, `token/route.ts`, and `route.ts`**

In each of these four files, change only the import and the session call — `requireSession` becomes `requireVolunteerSession`, and `const user = await requireSession();` becomes `const user = await requireVolunteerSession();`. Every other line (the `{ id }` destructure, the service call, `publicCall`, `safeErrorResponse`) stays exactly as it is today. For example, `src/app/api/calls/[id]/dial/route.ts` becomes:

```typescript
import { requireVolunteerSession } from "@/lib/auth/session";
import { startRecipientLeg } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createTwilioVoiceProvider } from "@/lib/twilio/client";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireVolunteerSession();
    const { id } = await params;
    const call = await startRecipientLeg(
      { id, userId: user.id },
      new SupabaseCallRepository(),
      createTwilioVoiceProvider(),
    );
    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

Apply the same two-line substitution (import + the `requireSession()` call) to `hangup/route.ts`, `token/route.ts`, and the bare `[id]/route.ts` (`GET`).

- [ ] **Step 3: Rewrite `src/app/api/calls/[id]/voicemail/route.ts`**

```typescript
import { createCampaignVoicemailSignedUrl } from "@/lib/campaigns/voicemail";
import { requireVolunteerSession } from "@/lib/auth/session";
import { leaveVoicemailOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { safeErrorResponse } from "@/lib/http-error";
import { createTwilioVoiceProvider } from "@/lib/twilio/client";
import { voicemailTwiml } from "@/lib/twilio/twiml";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireVolunteerSession();
    const { id } = await params;
    const config = getServerConfig();
    const signedUrl = await createCampaignVoicemailSignedUrl(user.campaignId);
    if (!signedUrl) {
      throw new Error("Voicemail media is unavailable");
    }

    const completionUrl = `${config.appBaseUrl}/api/twilio/voicemail-complete?session=${encodeURIComponent(id)}`;
    const call = await leaveVoicemailOwnedCall(
      { id, userId: user.id, twiml: voicemailTwiml(signedUrl, completionUrl) },
      new SupabaseCallRepository(),
      createTwilioVoiceProvider(),
    );

    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 4: Typecheck**

Run: `npm run typecheck`
Expected: PASS. `createCallSession`'s `user` parameter is now typed `VolunteerSession` (Task 12) and `requireVolunteerSession()` returns exactly that type, so `POST /api/calls` type-checks without a cast.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/calls
git commit -m "Require a volunteer session on call routes; voicemail uses the campaign recording"
```

---

## Phase 7 — Dialer UI

### Task 17: CallScript renders a script passed by prop instead of a hardcoded import

**Files:**
- Modify: `src/components/call-script.tsx`

**Interfaces:**
- Produces: `CallScript({ script }: { script: string })` (was `CallScript()` with no props).

The call script is currently a hardcoded `CALL_SCRIPT` import from `src/lib/call-script.ts` (as of the earlier markdown-rendering pass — it renders through `ReactMarkdown`/`remarkGfm`). It becomes campaign data now; the constant in `src/lib/call-script.ts` is kept (Task 25 reuses it as the seed text for the backfilled campaign) but this component no longer imports it directly.

- [ ] **Step 1: Edit `src/components/call-script.tsx`**

```typescript
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function CallScript({ script }: { script: string }) {
  return (
    <details className="call-script">
      <summary>Call script</summary>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{script}</ReactMarkdown>
    </details>
  );
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: fails at the `<CallScript />` call site in `src/components/dialer.tsx` (missing required `script` prop) — fixed in Task 18.

- [ ] **Step 3: Commit**

```bash
git add src/components/call-script.tsx
git commit -m "CallScript renders a script prop instead of a hardcoded constant"
```

---

### Task 18: Dialer component drops the admin link and accepts callScript/voicemailAvailable

**Files:**
- Modify: `src/components/dialer.tsx`
- Modify: `src/test/dialer.test.tsx`

**Interfaces:**
- Produces: `Dialer({ device, callScript, voicemailAvailable }: { device?: VoiceDeviceAdapter; callScript: string; voicemailAvailable: boolean })` (was `Dialer({ device, isAdmin })`).

Admins never reach `/dialer` anymore (Task 19 redirects them to `/admin`), so the `isAdmin` prop and its header link are removed entirely rather than kept dead. `voicemailAvailable` gates the "Leave voicemail" button alongside the existing `call.status === "active"` check, so a campaign with no voicemail uploaded yet can't attempt the handoff.

- [ ] **Step 1: Update the failing test file**

In `src/test/dialer.test.tsx`:

Delete the entire `it("shows an admin link only when isAdmin is true", ...)` test (currently lines 107–118).

Add a `defaultDialerProps` constant right after the `installMicrophone` function (before `function defaultFetchHandler`):

```typescript
const defaultDialerProps = { callScript: "Hi, this is {your name} calling.", voicemailAvailable: true };
```

Update every remaining `render(<Dialer device={...} />)` call in the file to spread it, e.g.:

```typescript
render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} />);
```

There are 9 more such call sites after removing the admin-link test (`device={new FakeVoiceDevice()}` at what are currently lines 128, 164, 323; `device={device}` at what are currently lines 187, 259, 299, 347, 373, 409) — apply the same `{...defaultDialerProps}` spread to each, keeping its existing `device={...}` value unchanged.

Add one new test at the end of the file, inside the `describe("Dialer", ...)` block, verifying the campaign-scoped props actually reach the DOM:

```typescript
  it("renders the campaign's call script and disables voicemail when the campaign has none", async () => {
    // Unlike the other tests in this file, this one drives the flow all the
    // way into the "call" phase (where CallScript renders), so /api/calls
    // needs a real { call, token } response — defaultFetchHandler() alone
    // only covers /api/contacts/next and /api/contacts/support-levels, and
    // an empty json({}) fallback would make startCall() throw and revert to
    // "reviewing" before CallScript ever mounts.
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "fake-token" });
      return json({});
    });
    const user = userEvent.setup();
    render(
      <Dialer
        device={new FakeVoiceDevice()}
        callScript="**Say hi** to {first name}."
        voicemailAvailable={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await screen.findByRole("heading", { name: "Alex Chen" });
    await user.click(screen.getByRole("button", { name: "Call" }));

    expect(await screen.findByText("Say hi")).toBeInTheDocument();
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- dialer.test.tsx`
Expected: FAIL — `Dialer` still takes `isAdmin` and renders `<CallScript />` with no `script` prop.

- [ ] **Step 3: Edit `src/components/dialer.tsx`**

Change the function signature:

```typescript
export function Dialer({
  device,
  callScript,
  voicemailAvailable,
}: {
  device?: VoiceDeviceAdapter;
  callScript: string;
  voicemailAvailable: boolean;
}) {
```

Remove the admin-link block from the header (delete the `{isAdmin ? (...) : null}` JSX), leaving:

```typescript
        <div className="user-cluster">
          <form action="/api/auth/sign-out" method="post">
            <button className="text-button" type="submit" disabled={busy}>
              Sign out
            </button>
          </form>
        </div>
```

Update the `<CallScript />` usage:

```typescript
                  <CallScript script={callScript} />
```

Update the `voicemailEnabled` prop passed to `CallControls`:

```typescript
                    <CallControls
                      muted={muted}
                      voicemailPending={call.status === "voicemail_requested"}
                      voicemailEnabled={call.status === "active" && voicemailAvailable}
                      onMute={toggleMute}
                      onVoicemail={leaveVoicemail}
                      onHangUp={hangUp}
                    />
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- dialer.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/dialer.tsx src/test/dialer.test.tsx
git commit -m "Dialer renders the campaign's call script and gates voicemail on its availability"
```

---

### Task 19: Dialer page becomes volunteer-only and fetches the campaign

**Files:**
- Modify: `src/app/dialer/page.tsx`

**Interfaces:**
- Consumes: `getSession` from `@/lib/auth/session` (Task 2); `getCampaignOrThrow` from `@/lib/campaigns/service` (Task 6); `SupabaseCampaignRepository` from `@/lib/campaigns/supabase-repository` (Task 7); `hasCampaignVoicemail` from `@/lib/campaigns/voicemail` (Task 8).

No test file exists for `src/app/dialer/page.tsx` today (it's a server component with no dedicated test, exercised manually per the README pilot checklist and by `dialer.test.tsx`'s component-level coverage of `<Dialer>` itself). This task follows that convention and is covered by Task 28's manual pass.

- [ ] **Step 1: Rewrite `src/app/dialer/page.tsx`**

```typescript
import { redirect } from "next/navigation";
import { Dialer } from "@/components/dialer";
import { getSession } from "@/lib/auth/session";
import { getCampaignOrThrow } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { hasCampaignVoicemail } from "@/lib/campaigns/voicemail";
import { hasPublicSupabaseConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function DialerPage() {
  if (!hasPublicSupabaseConfig()) {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Setup needed</p>
          <h1>Connect the call desk.</h1>
          <p>Add the Supabase and Twilio settings described in the README, then reload this page.</p>
        </section>
      </main>
    );
  }

  const session = await getSession();
  if (!session) redirect("/");
  if (session.role !== "volunteer" || !session.campaignId) redirect("/admin");

  const campaign = await getCampaignOrThrow(session.campaignId, new SupabaseCampaignRepository());
  const voicemailAvailable = await hasCampaignVoicemail(session.campaignId);

  return <Dialer callScript={campaign.callScript} voicemailAvailable={voicemailAvailable} />;
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS — `<Dialer>` now receives both required props.

- [ ] **Step 3: Commit**

```bash
git add src/app/dialer/page.tsx
git commit -m "Gate /dialer to volunteers and load the campaign's script and voicemail state"
```

---

## Phase 8 — Admin UI

### Task 20: Admin campaign API routes (create, rename/script, password, owners, voicemail)

**Files:**
- Create: `src/app/api/admin/campaigns/route.ts`
- Create: `src/app/api/admin/campaigns/[id]/route.ts`
- Create: `src/app/api/admin/campaigns/[id]/password/route.ts`
- Create: `src/app/api/admin/campaigns/[id]/owners/route.ts`
- Create: `src/app/api/admin/campaigns/[id]/owners/[adminId]/route.ts`
- Create: `src/app/api/admin/campaigns/[id]/voicemail/route.ts`
- Test: `src/test/admin-campaigns-routes.test.ts`

**Interfaces:**
- Consumes: `requireAdminSession` from `@/lib/auth/session` (Task 2); `resolveAdminActor` from `@/lib/auth/admins` (Task 3); `createCampaign`, `renameCampaign`, `setCampaignCallScript`, `setCampaignPassword`, `addCampaignOwner`, `removeCampaignOwner`, `getManagedCampaign` from `@/lib/campaigns/service` (Task 6); `SupabaseCampaignRepository` from `@/lib/campaigns/supabase-repository` (Task 7); `uploadCampaignVoicemail` from `@/lib/campaigns/voicemail` (Task 8); `safeErrorResponse` from `@/lib/http-error` (Task 14).

Every route follows the exact `requireAdminSession()` → `resolveAdminActor(session)` → service-function → `safeErrorResponse` shape already used by `src/app/api/admin/password/route.ts`.

- [ ] **Step 1: Write the failing tests**

Create `src/test/admin-campaigns-routes.test.ts`:

```typescript
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth/session";

const resolveAdminActor = vi.fn();
const createCampaign = vi.fn();
const renameCampaign = vi.fn();
const setCampaignCallScript = vi.fn();
const setCampaignPassword = vi.fn();
const addCampaignOwner = vi.fn();
const removeCampaignOwner = vi.fn();
const getManagedCampaign = vi.fn();
const uploadCampaignVoicemail = vi.fn();

vi.mock("@/lib/auth/admins", () => ({ resolveAdminActor }));
vi.mock("@/lib/campaigns/supabase-repository", () => ({ SupabaseCampaignRepository: class {} }));
vi.mock("@/lib/campaigns/service", () => ({
  createCampaign,
  renameCampaign,
  setCampaignCallScript,
  setCampaignPassword,
  addCampaignOwner,
  removeCampaignOwner,
  getManagedCampaign,
  CampaignServiceError: class CampaignServiceError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/lib/campaigns/voicemail", () => ({ uploadCampaignVoicemail }));

let sessionCookieValue: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "dialer_session" && sessionCookieValue ? { value: sessionCookieValue } : undefined,
  }),
}));

const { POST: createCampaignRoute } = await import("@/app/api/admin/campaigns/route");
const { PATCH: patchCampaignRoute } = await import("@/app/api/admin/campaigns/[id]/route");
const { POST: setPasswordRoute } = await import("@/app/api/admin/campaigns/[id]/password/route");
const { POST: addOwnerRoute } = await import("@/app/api/admin/campaigns/[id]/owners/route");
const { DELETE: removeOwnerRoute } = await import("@/app/api/admin/campaigns/[id]/owners/[adminId]/route");
const { POST: uploadVoicemailRoute } = await import("@/app/api/admin/campaigns/[id]/voicemail/route");

const actor = { id: "admin-1", name: "Will", isSuperAdmin: true };

function jsonRequest(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("admin campaign routes", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    sessionCookieValue = createSessionToken("Will", "admin", null).token;
    resolveAdminActor.mockResolvedValue(actor);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    sessionCookieValue = undefined;
  });

  it("POST /api/admin/campaigns creates a campaign and returns it", async () => {
    createCampaign.mockResolvedValue({ id: "campaign-1", name: "Spring Canvass", slug: "spring-canvass" });

    const response = await createCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns", {
        name: "Spring Canvass",
        volunteerPassword: "long-enough-1",
        ownerAdminIds: ["admin-2"],
      }),
    );

    expect(response.status).toBe(200);
    expect(createCampaign).toHaveBeenCalledWith(
      { name: "Spring Canvass", volunteerPassword: "long-enough-1", ownerAdminIds: ["admin-2"] },
      actor,
      expect.anything(),
    );
    const body = await response.json();
    expect(body.campaign).toEqual({ id: "campaign-1", name: "Spring Canvass", slug: "spring-canvass" });
  });

  it("POST /api/admin/campaigns rejects an unauthenticated request", async () => {
    sessionCookieValue = undefined;

    const response = await createCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns", { name: "X", volunteerPassword: "long-enough-1", ownerAdminIds: [] }),
    );

    expect(response.status).toBe(401);
    expect(createCampaign).not.toHaveBeenCalled();
  });

  it("PATCH /api/admin/campaigns/[id] renames and updates the call script", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1", name: "New name", callScript: "New script" });

    const response = await patchCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1", { name: "New name", callScript: "New script" }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(renameCampaign).toHaveBeenCalledWith("campaign-1", "New name", actor, expect.anything());
    expect(setCampaignCallScript).toHaveBeenCalledWith("campaign-1", "New script", actor, expect.anything());
  });

  it("POST /api/admin/campaigns/[id]/password updates the password", async () => {
    setCampaignPassword.mockResolvedValue(undefined);

    const response = await setPasswordRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1/password", { newPassword: "new-password-123" }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(setCampaignPassword).toHaveBeenCalledWith("campaign-1", "new-password-123", actor, expect.anything());
  });

  it("POST /api/admin/campaigns/[id]/owners adds an owner", async () => {
    addCampaignOwner.mockResolvedValue(undefined);

    const response = await addOwnerRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1/owners", { adminId: "admin-2" }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(addCampaignOwner).toHaveBeenCalledWith("campaign-1", "admin-2", actor, expect.anything());
  });

  it("DELETE /api/admin/campaigns/[id]/owners/[adminId] removes an owner", async () => {
    removeCampaignOwner.mockResolvedValue(undefined);

    const response = await removeOwnerRoute(new Request("http://localhost/api/admin/campaigns/campaign-1/owners/admin-2"), {
      params: Promise.resolve({ id: "campaign-1", adminId: "admin-2" }),
    });

    expect(response.status).toBe(200);
    expect(removeCampaignOwner).toHaveBeenCalledWith("campaign-1", "admin-2", actor, expect.anything());
  });

  it("POST /api/admin/campaigns/[id]/voicemail rejects a request with no file", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1" });

    const response = await uploadVoicemailRoute(
      new Request("http://localhost/api/admin/campaigns/campaign-1/voicemail", {
        method: "POST",
        body: new FormData(),
      }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(400);
    expect(uploadCampaignVoicemail).not.toHaveBeenCalled();
  });

  it("POST /api/admin/campaigns/[id]/voicemail uploads a valid file", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1" });
    uploadCampaignVoicemail.mockResolvedValue(undefined);

    const formData = new FormData();
    formData.set("file", new File(["fake-mp3-bytes"], "voicemail.mp3", { type: "audio/mpeg" }));

    const response = await uploadVoicemailRoute(
      new Request("http://localhost/api/admin/campaigns/campaign-1/voicemail", { method: "POST", body: formData }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(uploadCampaignVoicemail).toHaveBeenCalledWith("campaign-1", expect.any(File));
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- admin-campaigns-routes.test.ts`
Expected: FAIL — none of the six route files exist yet.

- [ ] **Step 3: Create `src/app/api/admin/campaigns/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { createCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const body = (await request.json().catch(() => null)) as
      | { name?: unknown; volunteerPassword?: unknown; ownerAdminIds?: unknown }
      | null;
    const name = typeof body?.name === "string" ? body.name : "";
    const volunteerPassword = typeof body?.volunteerPassword === "string" ? body.volunteerPassword : "";
    const ownerAdminIds = Array.isArray(body?.ownerAdminIds)
      ? body.ownerAdminIds.filter((id): id is string => typeof id === "string")
      : [];

    const campaign = await createCampaign(
      { name, volunteerPassword, ownerAdminIds },
      actor,
      new SupabaseCampaignRepository(),
    );
    return NextResponse.json({ campaign });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 4: Create `src/app/api/admin/campaigns/[id]/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { getManagedCampaign, renameCampaign, setCampaignCallScript } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as { name?: unknown; callScript?: unknown } | null;
    const repository = new SupabaseCampaignRepository();

    if (typeof body?.name === "string") {
      await renameCampaign(id, body.name, actor, repository);
    }
    if (typeof body?.callScript === "string") {
      await setCampaignCallScript(id, body.callScript, actor, repository);
    }

    const campaign = await getManagedCampaign(id, actor, repository);
    return NextResponse.json({ campaign });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 5: Create `src/app/api/admin/campaigns/[id]/password/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { setCampaignPassword } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as { newPassword?: unknown } | null;
    const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";

    await setCampaignPassword(id, newPassword, actor, new SupabaseCampaignRepository());
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 6: Create `src/app/api/admin/campaigns/[id]/owners/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { addCampaignOwner } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as { adminId?: unknown } | null;
    const adminId = typeof body?.adminId === "string" ? body.adminId : "";

    await addCampaignOwner(id, adminId, actor, new SupabaseCampaignRepository());
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 7: Create `src/app/api/admin/campaigns/[id]/owners/[adminId]/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { removeCampaignOwner } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; adminId: string }> },
) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id, adminId } = await params;

    await removeCampaignOwner(id, adminId, actor, new SupabaseCampaignRepository());
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 8: Create `src/app/api/admin/campaigns/[id]/voicemail/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { getManagedCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { uploadCampaignVoicemail } from "@/lib/campaigns/voicemail";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    // Confirms the actor can manage this campaign before touching storage.
    await getManagedCampaign(id, actor, new SupabaseCampaignRepository());

    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Choose an MP3 file to upload." }, { status: 400 });
    }

    await uploadCampaignVoicemail(id, file);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 9: Run the tests to verify they pass**

Run: `npm test -- admin-campaigns-routes.test.ts`
Expected: PASS

- [ ] **Step 10: Commit**

```bash
git add src/app/api/admin/campaigns src/test/admin-campaigns-routes.test.ts
git commit -m "Add admin campaign management API routes"
```

---

### Task 21: Admin campaign form components

**Files:**
- Create: `src/components/create-campaign-form.tsx`
- Create: `src/components/campaign-name-form.tsx`
- Create: `src/components/campaign-password-form.tsx`
- Create: `src/components/campaign-script-form.tsx`
- Create: `src/components/campaign-voicemail-form.tsx`
- Create: `src/components/campaign-owners-form.tsx`
- Modify: `src/app/globals.css`
- Test: `src/test/campaign-forms.test.tsx`

**Interfaces:**
- Consumes: `CampaignOwner` from `@/lib/campaigns/domain` (Task 5).
- Produces: `CreateCampaignForm({ admins })`, `CampaignNameForm({ campaignId, name })`, `CampaignPasswordForm({ campaignId })`, `CampaignScriptForm({ campaignId, callScript })`, `CampaignVoicemailForm({ campaignId, hasVoicemail })`, `CampaignOwnersForm({ campaignId, owners, admins })`.

Every form follows the exact structural pattern already used by `src/components/admin-password-form.tsx` and `src/components/password-form.tsx` (`"use client"`, local `useState` for field values/pending/error, `.sign-in-form`/`.field-group`/`.field-error`/`.form-message`/`.button` classes, no new design language) — this keeps the admin UI visually and structurally consistent with the rest of the app per the project's "keep the UI simple" convention. Full test coverage is written for `CreateCampaignForm` and `CampaignPasswordForm` (the two with the most branching); the remaining four are simpler mutations of the same pattern and are exercised by the manual verification pass in Task 28.

- [ ] **Step 1: Write the failing tests**

Create `src/test/campaign-forms.test.tsx`:

```typescript
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignPasswordForm } from "@/components/campaign-password-form";
import { CreateCampaignForm } from "@/components/create-campaign-form";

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

describe("CreateCampaignForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    refresh.mockReset();
  });

  const admins = [
    { id: "admin-1", name: "Ana" },
    { id: "admin-2", name: "Will" },
  ];

  it("submits the name, password, and selected owners", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ campaign: { id: "campaign-1" } }));
    const user = userEvent.setup();
    render(<CreateCampaignForm admins={admins} />);

    await user.type(screen.getByLabelText("Campaign name"), "Spring Canvass");
    await user.type(screen.getByLabelText("Volunteer password"), "long-enough-1");
    await user.click(screen.getByLabelText("Ana"));
    await user.click(screen.getByRole("button", { name: "Create campaign" }));

    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/campaigns",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          name: "Spring Canvass",
          volunteerPassword: "long-enough-1",
          ownerAdminIds: ["admin-1"],
        }),
      }),
    );
  });

  it("blocks submission of a short password without calling fetch", async () => {
    const user = userEvent.setup();
    render(<CreateCampaignForm admins={admins} />);

    await user.type(screen.getByLabelText("Campaign name"), "Spring Canvass");
    await user.type(screen.getByLabelText("Volunteer password"), "short");
    await user.click(screen.getByRole("button", { name: "Create campaign" }));

    expect(screen.getByText("Volunteer password must be at least 8 characters.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows the server error when creation fails", async () => {
    vi.mocked(fetch).mockResolvedValue(
      json({ error: "Another active campaign already uses that password. Choose a different one." }, 400),
    );
    const user = userEvent.setup();
    render(<CreateCampaignForm admins={admins} />);

    await user.type(screen.getByLabelText("Campaign name"), "Spring Canvass");
    await user.type(screen.getByLabelText("Volunteer password"), "long-enough-1");
    await user.click(screen.getByRole("button", { name: "Create campaign" }));

    expect(
      await screen.findByText("Another active campaign already uses that password. Choose a different one."),
    ).toBeInTheDocument();
  });
});

describe("CampaignPasswordForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("submits the new password and shows a confirmation on success", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(<CampaignPasswordForm campaignId="campaign-1" />);

    await user.type(screen.getByLabelText("New volunteer password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByText("Password updated.")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/campaigns/campaign-1/password",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ newPassword: "new-password-123" }),
      }),
    );
  });

  it("blocks submission of a short password without calling fetch", async () => {
    const user = userEvent.setup();
    render(<CampaignPasswordForm campaignId="campaign-1" />);

    await user.type(screen.getByLabelText("New volunteer password"), "short");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(screen.getByText("Password must be at least 8 characters.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows the server error on failure", async () => {
    vi.mocked(fetch).mockResolvedValue(
      json({ error: "Another active campaign already uses that password. Choose a different one." }, 400),
    );
    const user = userEvent.setup();
    render(<CampaignPasswordForm campaignId="campaign-1" />);

    await user.type(screen.getByLabelText("New volunteer password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(
      await screen.findByText("Another active campaign already uses that password. Choose a different one."),
    ).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- campaign-forms.test.tsx`
Expected: FAIL — neither component file exists yet.

- [ ] **Step 3: Create `src/components/create-campaign-form.tsx`**

```typescript
"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

const MIN_PASSWORD_LENGTH = 8;

export function CreateCampaignForm({ admins }: { admins: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [volunteerPassword, setVolunteerPassword] = useState("");
  const [ownerAdminIds, setOwnerAdminIds] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    if (!name.trim()) {
      setError("Enter a campaign name.");
      return;
    }
    if (volunteerPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`Volunteer password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setPending(true);
    setError(null);

    try {
      const response = await fetch("/api/admin/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), volunteerPassword, ownerAdminIds }),
      });

      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not create the campaign.");
      }

      router.refresh();
      setName("");
      setVolunteerPassword("");
      setOwnerAdminIds([]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the campaign.");
    } finally {
      setPending(false);
    }
  }

  function toggleOwner(adminId: string) {
    setOwnerAdminIds((current) =>
      current.includes(adminId) ? current.filter((id) => id !== adminId) : [...current, adminId],
    );
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="campaign-name">Campaign name</label>
        <input
          id="campaign-name"
          name="campaign-name"
          type="text"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
        />
      </div>
      <div className="field-group">
        <label htmlFor="campaign-password">Volunteer password</label>
        <input
          id="campaign-password"
          name="campaign-password"
          type="password"
          value={volunteerPassword}
          aria-describedby={error ? "campaign-password-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setVolunteerPassword(event.target.value);
            setError(null);
          }}
        />
        {error ? (
          <p id="campaign-password-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      {admins.length > 0 ? (
        <fieldset className="field-group">
          <legend>Owners</legend>
          {admins.map((admin) => (
            <label key={admin.id} className="checkbox-row">
              <input
                type="checkbox"
                checked={ownerAdminIds.includes(admin.id)}
                onChange={() => toggleOwner(admin.id)}
              />
              {admin.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Creating" : "Create campaign"}
      </button>
    </form>
  );
}
```

- [ ] **Step 4: Create `src/components/campaign-password-form.tsx`**

```typescript
"use client";

import { FormEvent, useState } from "react";

const MIN_PASSWORD_LENGTH = 8;

export function CampaignPasswordForm({ campaignId }: { campaignId: string }) {
  const [newPassword, setNewPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setPending(true);
    setError(null);
    setSuccess(false);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not update the password.");
      }
      setNewPassword("");
      setSuccess(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the password.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="campaign-password-input">New volunteer password</label>
        <input
          id="campaign-password-input"
          name="campaign-password-input"
          type="password"
          value={newPassword}
          aria-describedby={error ? "campaign-password-input-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setNewPassword(event.target.value);
            setError(null);
            setSuccess(false);
          }}
        />
        {error ? (
          <p id="campaign-password-input-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        {success ? <p className="form-message">Password updated.</p> : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Change password"}
      </button>
    </form>
  );
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- campaign-forms.test.tsx`
Expected: PASS

- [ ] **Step 6: Create the remaining four components (no dedicated tests — see task description)**

`src/components/campaign-name-form.tsx`:

```typescript
"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export function CampaignNameForm({ campaignId, name }: { campaignId: string; name: string }) {
  const router = useRouter();
  const [value, setValue] = useState(name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!value.trim()) {
      setError("Enter a campaign name.");
      return;
    }

    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: value.trim() }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not rename the campaign.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not rename the campaign.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="campaign-name-input">Name</label>
        <input
          id="campaign-name-input"
          name="campaign-name-input"
          type="text"
          value={value}
          aria-describedby={error ? "campaign-name-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
        />
        {error ? (
          <p id="campaign-name-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Save name"}
      </button>
    </form>
  );
}
```

`src/components/campaign-script-form.tsx`:

```typescript
"use client";

import { FormEvent, useState } from "react";

export function CampaignScriptForm({
  campaignId,
  callScript,
}: {
  campaignId: string;
  callScript: string;
}) {
  const [value, setValue] = useState(callScript);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    setPending(true);
    setError(null);
    setSuccess(false);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callScript: value }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not save the call script.");
      }
      setSuccess(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the call script.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="campaign-script-input">Markdown</label>
        <textarea
          id="campaign-script-input"
          name="campaign-script-input"
          rows={12}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
            setSuccess(false);
          }}
        />
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        {success ? <p className="form-message">Call script saved.</p> : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Save call script"}
      </button>
    </form>
  );
}
```

`src/components/campaign-voicemail-form.tsx`:

```typescript
"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export function CampaignVoicemailForm({
  campaignId,
  hasVoicemail,
}: {
  campaignId: string;
  hasVoicemail: boolean;
}) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!file) {
      setError("Choose an MP3 file first.");
      return;
    }

    setPending(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.set("file", file);
      const response = await fetch(`/api/admin/campaigns/${campaignId}/voicemail`, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not upload the voicemail.");
      }
      setFile(null);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not upload the voicemail.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <p>{hasVoicemail ? "A voicemail recording is set." : "No voicemail recording is set yet."}</p>
      <div className="field-group">
        <label htmlFor="campaign-voicemail-input">{hasVoicemail ? "Replace MP3" : "Upload MP3"}</label>
        <input
          id="campaign-voicemail-input"
          name="campaign-voicemail-input"
          type="file"
          accept="audio/mpeg"
          onChange={(event) => {
            setFile(event.target.files?.[0] || null);
            setError(null);
          }}
        />
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Uploading" : "Upload"}
      </button>
    </form>
  );
}
```

`src/components/campaign-owners-form.tsx`:

```typescript
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { CampaignOwner } from "@/lib/campaigns/domain";

export function CampaignOwnersForm({
  campaignId,
  owners,
  admins,
}: {
  campaignId: string;
  owners: CampaignOwner[];
  admins: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ownerIds = new Set(owners.map((owner) => owner.adminId));

  async function addOwner(adminId: string) {
    setPendingId(adminId);
    setError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/owners`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adminId }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not add owner.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add owner.");
    } finally {
      setPendingId(null);
    }
  }

  async function removeOwner(adminId: string) {
    setPendingId(adminId);
    setError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/owners/${adminId}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not remove owner.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove owner.");
    } finally {
      setPendingId(null);
    }
  }

  return (
    <div className="sign-in-form">
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {admins.map((admin) => (
        <label key={admin.id} className="checkbox-row">
          <input
            type="checkbox"
            checked={ownerIds.has(admin.id)}
            disabled={pendingId === admin.id}
            onChange={() => (ownerIds.has(admin.id) ? removeOwner(admin.id) : addOwner(admin.id))}
          />
          {admin.name}
        </label>
      ))}
    </div>
  );
}
```

- [ ] **Step 7: Add minimal CSS for the new list/checkbox layout**

`.notice-panel` and `.sign-in-form`/`.field-group` already cover most of this UI. Add two small rules to `src/app/globals.css`, near the existing `.field-group` rules (around line 676):

```css
.campaign-list {
  margin: 0 0 16px;
  padding: 0;
  list-style: none;
}

.campaign-list li + li {
  margin-top: 4px;
}

.checkbox-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font: inherit;
}

.checkbox-row + .checkbox-row {
  margin-top: 6px;
}
```

- [ ] **Step 8: Typecheck**

Run: `npm run typecheck`
Expected: PASS (these components aren't wired into any page yet — that's Tasks 22–23 — so there should be no unused-import or missing-prop errors from them individually).

- [ ] **Step 9: Commit**

```bash
git add src/components/create-campaign-form.tsx src/components/campaign-name-form.tsx src/components/campaign-password-form.tsx src/components/campaign-script-form.tsx src/components/campaign-voicemail-form.tsx src/components/campaign-owners-form.tsx src/app/globals.css src/test/campaign-forms.test.tsx
git commit -m "Add admin campaign settings form components"
```

---

### Task 22: Admin page lists accessible campaigns and offers campaign creation to super-admins

**Files:**
- Modify: `src/app/admin/page.tsx`

**Interfaces:**
- Consumes: `resolveAdminActor` from `@/lib/auth/admins` (Task 3); `listAdmins` from `@/lib/auth/admins` (Task 3); `listAccessibleCampaigns` from `@/lib/campaigns/service` (Task 6); `SupabaseCampaignRepository` from `@/lib/campaigns/supabase-repository` (Task 7); `CreateCampaignForm` from `@/components/create-campaign-form` (Task 21).

No dedicated test file exists for `src/app/admin/page.tsx` today — it's a server component exercised manually, per the existing convention for `src/app/dialer/page.tsx` and `src/app/test-call/page.tsx`. Covered by the manual pass in Task 28.

- [ ] **Step 1: Rewrite `src/app/admin/page.tsx`**

```typescript
import Link from "next/link";
import { AdminPasswordForm } from "@/components/admin-password-form";
import { CreateCampaignForm } from "@/components/create-campaign-form";
import { PasswordForm } from "@/components/password-form";
import { listAdmins, resolveAdminActor } from "@/lib/auth/admins";
import { getSession } from "@/lib/auth/session";
import { listAccessibleCampaigns } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { hasPublicSupabaseConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  if (!hasPublicSupabaseConfig()) {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Setup needed</p>
          <h1>Connect the call desk.</h1>
          <p>Add the Supabase and Twilio settings described in the README, then reload this page.</p>
        </section>
      </main>
    );
  }

  const session = await getSession();

  if (!session) {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Admin</p>
          <h1>Sign in</h1>
          <PasswordForm />
        </section>
      </main>
    );
  }

  if (session.role !== "admin") {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Admin</p>
          <h1>Not authorized.</h1>
          <p>This account isn&rsquo;t an admin.</p>
          <p>
            <Link href="/">Back to the call desk</Link>
          </p>
        </section>
      </main>
    );
  }

  const actor = await resolveAdminActor(session);
  const [campaigns, allAdmins] = await Promise.all([
    listAccessibleCampaigns(actor, new SupabaseCampaignRepository()),
    actor.isSuperAdmin ? listAdmins() : Promise.resolve([]),
  ]);

  return (
    <main className="centered-page">
      <section className="notice-panel">
        <p className="eyebrow">Admin</p>
        <h1>Change password</h1>
        <AdminPasswordForm />

        <p className="eyebrow">Campaigns</p>
        {campaigns.length > 0 ? (
          <ul className="campaign-list">
            {campaigns.map((campaign) => (
              <li key={campaign.id}>
                <Link href={`/admin/campaigns/${campaign.id}`}>{campaign.name}</Link>
              </li>
            ))}
          </ul>
        ) : (
          <p>You don&rsquo;t manage any campaigns yet.</p>
        )}

        {actor.isSuperAdmin ? <CreateCampaignForm admins={allAdmins} /> : null}

        <p>
          <Link href="/">Back to the call desk</Link>
        </p>
      </section>
    </main>
  );
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/app/admin/page.tsx
git commit -m "Admin page lists accessible campaigns and offers campaign creation"
```

---

### Task 23: Campaign settings page

**Files:**
- Create: `src/app/admin/campaigns/[id]/page.tsx`

**Interfaces:**
- Consumes: `resolveAdminActor`, `listAdmins` from `@/lib/auth/admins` (Task 3); `getSession` from `@/lib/auth/session` (Task 2); `getManagedCampaign`, `listCampaignOwners`, `CampaignServiceError` from `@/lib/campaigns/service` (Task 6); `SupabaseCampaignRepository` from `@/lib/campaigns/supabase-repository` (Task 7); `hasCampaignVoicemail` from `@/lib/campaigns/voicemail` (Task 8); `getContactStats` from `@/lib/contacts/service` (Task 10); `SupabaseContactRepository` from `@/lib/contacts/supabase-repository`; the five campaign form components from Task 21.

No dedicated test file — same convention as Task 22, covered by Task 28's manual pass.

- [ ] **Step 1: Create `src/app/admin/campaigns/[id]/page.tsx`**

```typescript
import Link from "next/link";
import { redirect } from "next/navigation";
import { CampaignNameForm } from "@/components/campaign-name-form";
import { CampaignOwnersForm } from "@/components/campaign-owners-form";
import { CampaignPasswordForm } from "@/components/campaign-password-form";
import { CampaignScriptForm } from "@/components/campaign-script-form";
import { CampaignVoicemailForm } from "@/components/campaign-voicemail-form";
import { listAdmins, resolveAdminActor } from "@/lib/auth/admins";
import { getSession } from "@/lib/auth/session";
import { CampaignServiceError, getManagedCampaign, listCampaignOwners } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { hasCampaignVoicemail } from "@/lib/campaigns/voicemail";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { getContactStats } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";

export const dynamic = "force-dynamic";

export default async function CampaignSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  if (!hasPublicSupabaseConfig()) {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Setup needed</p>
          <h1>Connect the call desk.</h1>
          <p>Add the Supabase and Twilio settings described in the README, then reload this page.</p>
        </section>
      </main>
    );
  }

  const session = await getSession();
  if (!session) redirect("/admin");
  if (session.role !== "admin") redirect("/admin");

  const { id } = await params;
  const actor = await resolveAdminActor(session);
  const repository = new SupabaseCampaignRepository();

  let campaign;
  try {
    campaign = await getManagedCampaign(id, actor, repository);
  } catch (error) {
    if (error instanceof CampaignServiceError) {
      return (
        <main className="centered-page">
          <section className="notice-panel">
            <p className="eyebrow">Admin</p>
            <h1>Not authorized.</h1>
            <p>{error.message}</p>
            <p>
              <Link href="/admin">Back to campaigns</Link>
            </p>
          </section>
        </main>
      );
    }
    throw error;
  }

  const [owners, stats, voicemailAvailable, allAdmins] = await Promise.all([
    listCampaignOwners(id, actor, repository),
    getContactStats(id, new SupabaseContactRepository()),
    hasCampaignVoicemail(id),
    actor.isSuperAdmin ? listAdmins() : Promise.resolve([]),
  ]);

  return (
    <main className="centered-page">
      <section className="notice-panel">
        <p className="eyebrow">Campaign</p>
        <CampaignNameForm campaignId={campaign.id} name={campaign.name} />

        <p className="eyebrow">Volunteer password</p>
        <CampaignPasswordForm campaignId={campaign.id} />

        <p className="eyebrow">Call script</p>
        <CampaignScriptForm campaignId={campaign.id} callScript={campaign.callScript} />

        <p className="eyebrow">Voicemail</p>
        <CampaignVoicemailForm campaignId={campaign.id} hasVoicemail={voicemailAvailable} />

        <p className="eyebrow">Contact list</p>
        <p>
          {stats.contacted} of {stats.total} contacted ({stats.total - stats.contacted} remaining). Import
          more with <code>npm run import-contacts -- {campaign.slug} file.csv</code>.
        </p>

        <p className="eyebrow">Owners</p>
        <ul className="campaign-list">
          {owners.map((owner) => (
            <li key={owner.adminId}>{owner.name}</li>
          ))}
        </ul>
        {actor.isSuperAdmin ? (
          <CampaignOwnersForm campaignId={campaign.id} owners={owners} admins={allAdmins} />
        ) : null}

        <p>
          <Link href="/admin">Back to campaigns</Link>
        </p>
      </section>
    </main>
  );
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/app/admin/campaigns
git commit -m "Add the campaign settings page"
```

---

## Phase 9 — Scripts and the follow-up migration

### Task 24: import-contacts.ts requires a campaign argument

**Files:**
- Modify: `scripts/import-contacts.ts`

**Interfaces:**
- Produces: CLI usage `npm run import-contacts -- <campaign-slug> path/to/file.csv` (was `npm run import-contacts -- path/to/file.csv`).

No test file exists for this script today (confirmed — no `import-contacts.test.ts` in `src/test/`; like `create-admin.ts`, it's a direct-Supabase-call operational script verified manually). This task follows that convention.

- [ ] **Step 1: Edit `scripts/import-contacts.ts`**

Change the argument parsing and add a campaign lookup at the top of `main()`. Replace:

```typescript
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

  const text = readFileSync(filePath, "utf-8");
```

with:

```typescript
async function main() {
  const [campaignSlug, filePath] = process.argv.slice(2);
  if (!campaignSlug || !filePath) {
    console.error("Usage: npm run import-contacts -- <campaign-slug> path/to/file.csv");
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

  const { data: campaign, error: campaignError } = await admin
    .from("campaigns")
    .select("id")
    .eq("slug", campaignSlug)
    .maybeSingle();
  if (campaignError) {
    console.error(`Failed to look up campaign "${campaignSlug}": ${campaignError.message}`);
    process.exit(1);
  }
  if (!campaign) {
    console.error(`No campaign found with slug "${campaignSlug}".`);
    process.exit(1);
  }

  const text = readFileSync(filePath, "utf-8");
```

Then, inside the per-row loop, change the existing-row lookup to also fetch `campaign_id` and skip a row whose `qomon_id` already belongs to a different campaign (contacts stay globally unique by `qomon_id`, per the design). Replace:

```typescript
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
        preferred_language: row.preferred_language || null,
        city: row.city || null,
        riding: row.riding || null,
        province: row.province || null,
        tags,
      },
      { onConflict: "qomon_id" },
    );
```

with:

```typescript
    const { data: existing, error: lookupError } = await admin
      .from("contacts")
      .select("id, campaign_id")
      .eq("qomon_id", qomonId)
      .maybeSingle();
    if (lookupError) {
      console.warn(`Row ${rowNumber}: skipped — ${lookupError.message}`);
      skipped += 1;
      continue;
    }
    if (existing && existing.campaign_id !== campaign.id) {
      console.warn(`Row ${rowNumber}: skipped — qomon_id ${qomonId} already belongs to a different campaign.`);
      skipped += 1;
      continue;
    }

    const { error: upsertError } = await admin.from("contacts").upsert(
      {
        qomon_id: qomonId,
        campaign_id: campaign.id,
        first_name: row.first_name,
        last_name: row.last_name,
        phone_e164: phone.e164,
        total_donations: totalDonations,
        member_status: row.member_status || null,
        preferred_language: row.preferred_language || null,
        city: row.city || null,
        riding: row.riding || null,
        province: row.province || null,
        tags,
      },
      { onConflict: "qomon_id" },
    );
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add scripts/import-contacts.ts
git commit -m "Scope contact imports to a campaign"
```

---

### Task 25: One-time backfill script

**Files:**
- Create: `scripts/backfill-campaign.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: `hashPassword` from `src/lib/auth/password.ts`; `CALL_SCRIPT` from `src/lib/call-script.ts` (kept from the earlier markdown-rendering pass specifically as this script's seed text — see Task 17's note).
- Produces: CLI `npm run backfill-campaign -- "Campaign Name" "Existing Admin Name"`.

Mirrors `scripts/create-admin.ts`'s style exactly (plain `createClient` with the service role key, `process.argv` parsing, `console.error`/`process.exit(1)` on failure). No test file — same convention as `create-admin.ts` and `import-contacts.ts`, verified manually against a staging Supabase project as documented in the README (Task 27).

- [ ] **Step 1: Create `scripts/backfill-campaign.ts`**

```typescript
import { createClient } from "@supabase/supabase-js";
import { hashPassword } from "../src/lib/auth/password";
import { CALL_SCRIPT } from "../src/lib/call-script";

async function main() {
  const [campaignName, adminName] = process.argv.slice(2);
  if (!campaignName || !adminName) {
    console.error('Usage: npm run backfill-campaign -- "Campaign Name" "Existing Admin Name"');
    process.exit(1);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const dialerPassword = process.env.DIALER_PASSWORD;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in the environment.");
    process.exit(1);
  }
  if (!dialerPassword) {
    console.error(
      "Missing DIALER_PASSWORD in the environment — it becomes the new campaign's volunteer password.",
    );
    process.exit(1);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: adminRow, error: adminLookupError } = await admin
    .from("admins")
    .select("id, name")
    .eq("name_normalized", adminName.trim().toLowerCase())
    .maybeSingle();
  if (adminLookupError) {
    console.error(`Failed to look up admin "${adminName}": ${adminLookupError.message}`);
    process.exit(1);
  }
  if (!adminRow) {
    console.error(`No admin found named "${adminName}". Create one first with npm run create-admin.`);
    process.exit(1);
  }

  const { error: promoteError } = await admin
    .from("admins")
    .update({ is_super_admin: true })
    .eq("id", adminRow.id);
  if (promoteError) {
    console.error(`Failed to promote "${adminRow.name}" to super-admin: ${promoteError.message}`);
    process.exit(1);
  }

  const slugBase =
    campaignName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "campaign";

  const { data: campaign, error: campaignError } = await admin
    .from("campaigns")
    .insert({
      name: campaignName.trim(),
      slug: slugBase,
      volunteer_password_hash: await hashPassword(dialerPassword),
      call_script: CALL_SCRIPT,
    })
    .select("id, slug")
    .single();
  if (campaignError || !campaign) {
    console.error(`Failed to create campaign: ${campaignError?.message || "no record returned"}`);
    process.exit(1);
  }

  const { error: ownerError } = await admin
    .from("campaign_owners")
    .insert({ campaign_id: campaign.id, admin_id: adminRow.id });
  if (ownerError) {
    console.error(`Failed to add "${adminRow.name}" as owner: ${ownerError.message}`);
    process.exit(1);
  }

  const voicemailBucket = process.env.SUPABASE_VOICEMAIL_BUCKET?.trim() || "voicemail";
  const voicemailObject = process.env.SUPABASE_VOICEMAIL_OBJECT?.trim() || "central.mp3";
  const { data: existingVoicemail, error: downloadError } = await admin.storage
    .from(voicemailBucket)
    .download(voicemailObject);
  if (downloadError) {
    console.warn(
      `No existing voicemail found at ${voicemailBucket}/${voicemailObject} (${downloadError.message}) — skipping voicemail copy.`,
    );
  } else {
    const { error: uploadError } = await admin.storage
      .from(voicemailBucket)
      .upload(`${campaign.id}.mp3`, existingVoicemail, { contentType: "audio/mpeg", upsert: true });
    if (uploadError) {
      console.error(`Failed to copy the voicemail to the new campaign: ${uploadError.message}`);
      process.exit(1);
    }
    console.log(`Copied the existing voicemail to ${campaign.id}.mp3.`);
  }

  const tables = ["contacts", "call_audit", "contact_interactions"] as const;
  for (const table of tables) {
    const { error: backfillError, count } = await admin
      .from(table)
      .update({ campaign_id: campaign.id }, { count: "exact" })
      .is("campaign_id", null);
    if (backfillError) {
      console.error(`Failed to backfill ${table}: ${backfillError.message}`);
      process.exit(1);
    }
    console.log(`Backfilled ${count ?? 0} row(s) in ${table}.`);
  }

  console.log(`Campaign "${campaign.slug}" is ready. "${adminRow.name}" is now a super-admin and owner.`);
}

void main();
```

- [ ] **Step 2: Add the npm script**

In `package.json`, add a new entry to `"scripts"` right after `"import-contacts"`:

```json
    "import-contacts": "tsx scripts/import-contacts.ts",
    "backfill-campaign": "tsx scripts/backfill-campaign.ts",
    "create-admin": "tsx scripts/create-admin.ts",
```

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add scripts/backfill-campaign.ts package.json
git commit -m "Add the one-time campaign backfill script"
```

---

### Task 26: Follow-up migration — require campaign_id

**Files:**
- Create: `supabase/migrations/20260823000100_require_campaign_id.sql`

**Interfaces:**
- Produces: `NOT NULL` constraints on `contacts.campaign_id`, `call_audit.campaign_id`, `contact_interactions.campaign_id`.

This migration is only safe to apply **after** Task 25's backfill script has been run against the target database and confirmed to report zero remaining null `campaign_id` rows (its own log output — "Backfilled N row(s)" — plus a manual `select count(*) from contacts where campaign_id is null;` per table is the verification step, since there's no automated harness for this repo's SQL, as noted in Task 1).

- [ ] **Step 1: Write the migration SQL**

```sql
alter table public.contacts
  alter column campaign_id set not null;

alter table public.call_audit
  alter column campaign_id set not null;

alter table public.contact_interactions
  alter column campaign_id set not null;
```

- [ ] **Step 2: Commit**

```bash
git add supabase/migrations/20260823000100_require_campaign_id.sql
git commit -m "Require campaign_id once the backfill has run"
```

---

## Phase 10 — Docs and verification

### Task 27: README updates

**Files:**
- Modify: `README.md`

**Interfaces:** none (documentation only).

- [ ] **Step 1: Update the "Set the shared password" section**

That section (currently describing `DIALER_PASSWORD` as a single shared volunteer password) needs to become "campaigns each have their own volunteer password, set via the admin UI or the backfill script" — replace its content to explain: `AUTH_SESSION_SECRET` is still required exactly as documented; there's no more app-wide `DIALER_PASSWORD` env var; a campaign's volunteer password is set when a super-admin creates it (or later changed by an owner) through `/admin`, not through environment configuration.

- [ ] **Step 2: Add a "Campaigns" section**

Insert a new section after "Apply the database migrations" and before "Add an admin" describing, in the same terse operational style as the rest of the README: campaigns are created via `/admin` by a super-admin (name, initial volunteer password, initial owners); the very first super-admin has to be bootstrapped with the one-time `npm run backfill-campaign -- "Campaign Name" "Existing Admin Name"` script (documented inputs: reads `DIALER_PASSWORD` from the environment as the seed password, requires an admin created first via `npm run create-admin`, copies the existing `SUPABASE_VOICEMAIL_BUCKET`/`SUPABASE_VOICEMAIL_OBJECT` voicemail into the new campaign, and reassigns every existing contact/call/interaction row to it); each campaign's voicemail is uploaded from its settings page in `/admin` rather than through Supabase Storage directly; each campaign's contact list is still imported via `npm run import-contacts -- <campaign-slug> path/to/file.csv` (now requiring the slug argument).

- [ ] **Step 3: Update the "Upload the voicemail" section**

Replace its content (currently "Upload one MP3 to the private `voicemail` bucket as `central.mp3`...") to describe the per-campaign upload flow from `/admin/campaigns/[id]` instead, keeping the guidance about testing a real staging call after every replacement.

- [ ] **Step 4: Update the "Seed contacts" section**

Update the `npm run import-contacts -- path/to/file.csv` usage line to `npm run import-contacts -- <campaign-slug> path/to/file.csv`.

- [ ] **Step 5: Update the two remaining `DIALER_PASSWORD` mentions**

The "Auth and Supabase setup" intro paragraph (`AUTH_SESSION_SECRET` signs the session cookie; ... rotating `DIALER_PASSWORD` only blocks new sign-ins...) and the "Operations" section's incident-response guidance (`also rotate DIALER_PASSWORD at the same time`) both need their `DIALER_PASSWORD` references replaced with "rotate the affected campaign's volunteer password from its settings page in `/admin`".

- [ ] **Step 6: Update the "Pilot checklist"**

Item 1 ("Sign in with a name and the shared password...") should read "...and the campaign's volunteer password..." to match the new per-campaign model.

- [ ] **Step 7: Commit**

```bash
git add README.md
git commit -m "Update README for campaigns"
```

---

### Task 28: Manual verification pass

**Files:** none (verification only — no code changes).

Per this project's standing convention for UI/frontend changes: run the app and click through the real flow before calling this done, rather than relying on type checking and unit tests alone to prove the feature works end-to-end.

- [ ] **Step 1: Run the full automated suite one more time**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all green. This is the last point to catch any drift introduced across the 27 preceding tasks before moving to manual verification.

- [ ] **Step 2: Start the dev server against a real (or scratch/staging) Supabase + Twilio project**

Run: `npm run dev`

- [ ] **Step 3: Bootstrap and click through as a super-admin**

With `.env.local` filled in (no more `DIALER_PASSWORD`) and the two new migrations applied: create an admin (`npm run create-admin -- "Test Admin" "a-password"`), sign in at `/`, confirm the "not authorized" panel at `/admin` disappears once that admin exists, use the "Create campaign" form to create a campaign with a volunteer password and no initial owners, confirm the new campaign appears in the list, open its settings page, rename it, edit and save the call script, upload an MP3 as its voicemail, add another admin as a co-owner (create a second admin first via the script), and remove them again.

- [ ] **Step 4: Click through as a volunteer**

Sign out, sign in with the campaign's volunteer password and any name, confirm it lands on `/dialer` (not `/test-call`/`/tutorial` — those still exist for onboarding but aren't part of this feature), confirm the call script rendered in the call view matches what was saved in the admin settings, confirm "Leave voicemail" is enabled only if a voicemail was uploaded in Step 3, claim a contact (import one first via `npm run import-contacts -- <slug> path/to/file.csv` if the campaign has none), and confirm the phone number never appears anywhere in the page (matching the existing privacy guarantee).

- [ ] **Step 5: Confirm admins can no longer reach the dialer**

While signed in as the admin from Step 3, navigate directly to `/dialer` and confirm it redirects to `/admin` rather than showing the call desk.

- [ ] **Step 6: Confirm campaign isolation**

Create a second campaign with a different volunteer password, import a contact into it, sign in as its volunteer, and confirm claiming a contact never surfaces the first campaign's contacts, script, or voicemail.

No commit for this task — it's verification only. If any step surfaces a bug, fix it in the relevant earlier task's files, re-run that task's tests, and re-run this verification pass before considering the plan complete.
