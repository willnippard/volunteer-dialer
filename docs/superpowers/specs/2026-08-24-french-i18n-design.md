# French support — Design

## Summary

Add French as a second language for the volunteer-facing flow. All UI copy in
scope moves into a JSON dictionary (`en.json`), with lookups replacing
hardcoded strings. A `fr.json` translation and a visible EN/FR toggle follow
in a second phase once the English dictionary is wired through and correct.

## Goals

- Every volunteer-facing page/component reads its copy from a dictionary
  instead of a hardcoded string.
- A person can switch between English and French with a visible toggle, and
  the choice persists across visits (cookie), without changing any URLs.
- The mechanism works for both Server Components (most pages) and Client
  Components (`Dialer` and most of what it renders), since this app is a mix
  of both.

## Non-goals

- Admin dashboard (`/admin`, `/admin/campaigns/[id]`) and its forms — admins
  are internal staff, not volunteers. Stays English-only.
- Campaign-authored or volunteer-authored content: call script body, contact
  data, feedback notes, support-level labels (fetched from
  `/api/contacts/support-levels`, which are per-campaign admin config, not
  static app copy).
- `src/app/error.tsx` (root error boundary) — a rare fallback screen that
  sits above where locale is resolved; not worth the added complexity for a
  screen almost nobody sees.
- Locale-prefixed URLs (`/fr/...`) — no SEO need for an internal tool; a
  cookie is simpler and avoids restructuring every route.
- Browser-language auto-detection — manual toggle only, defaulting to
  English.

## Scope: pages & components

Everything under the new `(volunteer)` route group (paths unchanged):

- `/` (`page.tsx`, shared `PasswordForm` — also used from `/admin`'s sign-in
  state, which is fine: it only shows French if that visitor's cookie is set
  to French)
- `/welcome` (`Welcome`)
- `/tutorial`, `/tutorial/[step]` (`Tutorial`, `TutorialPreview`,
  `TUTORIAL_STEPS` data)
- `/test-setup` (`Landing`, `TestCall`)
- `/dialer` (`Dialer` and everything it renders: `CallControls`,
  `CallStatusRail`, `ContactCard`, `CallScript` chrome, `FeedbackForm`)

Included cleanup: the "Setup needed" notice panel
(`hasPublicSupabaseConfig()` fallback) is currently duplicated verbatim
across five pages (`/`, `/welcome`, `/tutorial`, `/tutorial/[step]`,
`/test-setup`, and `/admin`). Extract it to one shared
`SetupNeededNotice` component so it's translated once, not five times.

## Architecture

### Dictionary

- `src/lib/i18n/dictionaries/en.json` — one nested JSON file, keyed by
  page/component (`signIn`, `setupNeeded`, `welcome`, `tutorial`, `dialer`,
  `callControls`, `callStatus`, `contactCard`, `feedbackForm`, `landing`,
  `testCall`, `languageToggle`, ...). `tutorial` includes the
  `TUTORIAL_STEPS` copy (title/term/description per step).
- `src/lib/i18n/dictionaries/fr.json` — same shape, added in phase 2.
- `src/lib/i18n/dictionaries.ts` — `type Locale = "en" | "fr"`,
  `DEFAULT_LOCALE = "en"`, `hasLocale()`, `getDictionary(locale)` (static
  import is fine at this size — no need for the dynamic-import-per-locale
  pattern from the Next.js docs), `type Dictionary = typeof en`.

### Locale resolution

- `src/lib/i18n/locale.ts` — `LOCALE_COOKIE_NAME = "dialer_locale"`,
  `getLocale()` reads the cookie via `cookies()` (same pattern as
  `SESSION_COOKIE_NAME` in `src/lib/auth/session.ts`), falls back to
  `DEFAULT_LOCALE` if missing/invalid.
- `src/lib/i18n/actions.ts` — `"use server"` `setLocale(locale: Locale)`:
  validates against `hasLocale`, writes the cookie (`httpOnly`, `sameSite:
  "lax"`, `path: "/"`, ~1 year `maxAge`).

### Getting strings into components

- Only `page.tsx` files (and the route group's `layout.tsx`) call the
  server-side `getServerDictionary()` helper (`getDictionary(await
  getLocale())`) — nothing lower in the tree reads cookies itself. Every
  Server Component below that (`Welcome`, `Tutorial`, `TutorialPreview`,
  `SetupNeededNotice`) is a plain synchronous function that receives the
  already-resolved dictionary (or, for `SetupNeededNotice`, the three
  strings it needs) as a prop. This isn't just style: these components have
  existing unit tests that render them directly with React Testing
  Library's synchronous `render()`, which cannot render an async Server
  Component (that only works inside Next's own RSC pipeline) — so they must
  stay synchronous and prop-driven to remain testable. Tests pass
  `dictionary={getDictionary("en")}` directly, no cookie/request mocking
  needed.
- Client Components (`Dialer` and its render tree, `Landing`, `PasswordForm`,
  `FeedbackForm`, `TestCall`) use a `useDictionary()` hook backed by
  `src/lib/i18n/locale-context.tsx`'s `"use client"` `LocaleProvider`,
  instead of a prop, since they're already spared the async-component
  problem (hooks work fine in an ordinary synchronous client component).
- One `LocaleProvider`, set up once in the route group's layout (below),
  covers every client component in the tree regardless of how many Server
  Component layers sit between the provider and a given client component —
  this is the standard Next.js "client provider wrapping server children"
  pattern, not something that needs re-establishing per page.
- `useDictionary()` falls back to the English dictionary when there's no
  `LocaleProvider` in the tree, rather than throwing. This matters for two
  cases: existing component tests that render a client component with no
  provider at all, and `PasswordForm`, which is shared between `/` (inside
  the `(volunteer)` group's provider) and `/admin`'s signed-out state
  (outside the group, no provider — admin stays English-only either way).
- `SetupNeededNotice` (`src/components/setup-needed-notice.tsx`) is a plain
  presentational component taking `eyebrow`/`title`/`body` as props — it has
  no locale awareness of its own. Pages inside `(volunteer)` pass
  `{...dictionary.setupNeeded}`; `/admin/page.tsx` passes the same three
  English strings it hardcodes today. This keeps `/admin` fully decoupled
  from the locale system rather than relying on it happening to read a
  cookie that's always unset for admins.

### Route group & layout

- New `src/app/(volunteer)/` route group holds `page.tsx`, `welcome/`,
  `tutorial/`, `test-setup/`, `dialer/` exactly as they exist today (route
  groups don't affect the URL, so `/`, `/welcome`, `/tutorial/[step]`,
  `/test-setup`, `/dialer` are unchanged).
- `src/app/(volunteer)/layout.tsx`: resolves `locale` and `dictionary` once,
  renders `<LocaleProvider dictionary={dictionary}>{children}</LocaleProvider>`,
  and renders `<LanguageToggle currentLocale={locale} />` so the toggle
  appears consistently on every page in scope, including sign-in.
- `LanguageToggle` (`src/components/language-toggle.tsx`, `"use client"`):
  two small EN/FR controls; on click calls the `setLocale` server action,
  then `router.refresh()` to re-render the current route with the new
  cookie value — consistent with these pages already declaring `dynamic =
  "force-dynamic"`.

## Phasing

1. **This pass:** all of the above, with `en.json` as the only dictionary.
   Every in-scope string moves from hardcoded JSX/data into dictionary
   lookups; visible behavior and copy are unchanged. `LanguageToggle` renders
   but only "en" has real content yet (selecting "fr" would show the same
   English strings until phase 2 — acceptable since phase 2 follows
   immediately after, in the same effort).
2. **Follow-up:** write `fr.json` with real French translations (done
   directly, not machine-placeholder text), at which point the toggle
   becomes fully functional.

## Testing

Because `useDictionary()` falls back to the English dictionary with no
provider, and `Welcome`/`Tutorial`/`TutorialPreview`/`SetupNeededNotice` take
the dictionary as an explicit prop rather than fetching it, most existing
component tests (`dialer.test.tsx`, `feedback-form.test.tsx`,
`landing.test.tsx`, `password-form.test.tsx`, `test-call.test.tsx`,
call-status/call-controls/contact-card tests) need **no changes** — the
displayed text is byte-identical to today's hardcoded strings.

The exceptions are the two prop-driven Server Components with existing
tests: `welcome.test.tsx` and `tutorial.test.tsx` need to pass
`dictionary={getDictionary("en")}` into `render(<Welcome ... />)` /
`render(<Tutorial ... />)`, since that prop is now required.

New tests: `dictionaries.ts` (`hasLocale`/`getDictionary`), `locale.ts`
(`getLocale` defaulting behavior), `locale-context.tsx` (fallback dictionary
with no provider, override with a provider), and `LanguageToggle` (renders
both options, calls the server action and refreshes on click).

No test coverage for translation *content* correctness (that's a
human-review concern for `fr.json` in phase 2, not something a unit test can
meaningfully assert).
