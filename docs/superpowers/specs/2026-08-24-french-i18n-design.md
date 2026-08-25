# French support — Design

## Summary

Add French as a second language for the volunteer-facing flow. All UI copy in
scope moves into a JSON dictionary (`en.json`), with lookups replacing
hardcoded strings, and a visible EN/FR toggle ships in this same pass. A
`fr.json` translation follows in a second phase — the toggle is fully wired
end-to-end already, it just has nothing but English to show until then.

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

- `/` (`page.tsx`, shared `PasswordForm` — also rendered from `/admin`'s
  sign-in state with no `dictionary` prop at all, so it renders off the
  same English default every component falls back to, unaffected by
  whatever a volunteer's locale cookie says)
- `/welcome` (`Welcome`)
- `/tutorial`, `/tutorial/[step]` (`Tutorial`, `TutorialPreview`,
  `TUTORIAL_STEPS` data)
- `/test-setup` (`Landing`, `TestCall`)
- `/dialer` (`Dialer` and everything it renders: `CallControls`,
  `CallStatusRail`, `ContactCard`, `CallScript` chrome, `FeedbackForm`)

Included cleanup: the "Setup needed" notice panel
(`hasPublicSupabaseConfig()` fallback) is currently duplicated verbatim
across six pages (`/`, `/welcome`, `/tutorial`, `/tutorial/[step]`,
`/test-setup`, and `/admin`). Extract it to one shared
`SetupNeededNotice` component so it's translated once, not six times.

## Architecture

### Dictionary

- `src/lib/i18n/dictionaries/en.json` — one nested JSON file, keyed by
  page/component (`common`, `signIn`, `setupNeeded`, `passwordForm`,
  `welcome`, `tutorial`, `dialer`, `callControls`, `callStatus`,
  `contactCard`, `callScript`, `feedbackForm`, `landing`, `testCall`, ...).
  `tutorial.steps` holds the translatable part of today's `TUTORIAL_STEPS`
  copy (title/term/description per step) — see Tutorial data below.
  `LanguageToggle`'s own labels ("EN"/"FR", its `aria-label`) are hardcoded,
  not part of the dictionary.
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

No Context, no Provider — every component that needs translated text takes
an **optional** `dictionary?: Dictionary` prop (or, for `SetupNeededNotice`,
`dictionary?: Dictionary["setupNeeded"]`), defaulting via a plain
destructuring default to `getDictionary(DEFAULT_LOCALE)` (English) when not
passed. Real pages always pass their resolved dictionary explicitly; the
default exists purely so every *existing* test call site — which renders
these components with no dictionary prop at all — keeps compiling and
passing unchanged, since a destructuring default is an ordinary synchronous
function call, not a hook, so it's exactly as safe in a real Server
Component as in a test. Two things ruled in prop-threading over a
Context-based approach in the first place:

- **A shared component can sit on both a server-only path and a
  client-only path.** `CallStatusRail` (`call-status.tsx`) is rendered both
  inside `Dialer` (a Client Component) and inside `TutorialPreview`, which
  is rendered from `Tutorial` → `TutorialStepPage`, a plain Server
  Component with no Client Component anywhere above it. A real React
  Server Component cannot call a Context hook at all (`useContext` throws
  outside client rendering) — so any shared leaf reachable from a pure
  server path must take its strings as props, not read them from context.
  Rather than deciding this case-by-case per component, every component in
  scope follows the same rule.
- **Existing unit tests render most of these components directly and
  synchronously** with React Testing Library. A prop is trivial to supply
  in a test (`dictionary={getDictionary("en")}`); no provider wrapper, no
  mocking `next/headers`, and it also sidesteps the fact that an async
  Server Component (one that calls `cookies()` itself) can't be rendered by
  RTL's synchronous `render()` at all — that only works inside Next's own
  RSC pipeline.

So each `page.tsx` in scope independently calls the server-side
`getServerDictionary()` helper (`getDictionary(await getLocale())`) —
exactly the same pattern these pages already use for their own independent
`getSession()`/`hasPublicSupabaseConfig()` calls — and passes `dictionary`
into whatever it renders (`Welcome`, `Tutorial`, `Dialer`, `Landing`,
`PasswordForm`). Components pass it further down to their own children
(`Dialer` → `ContactCard`/`CallControls`/`CallStatusRail`/`CallScript`/
`FeedbackForm`; `Tutorial` → `TutorialPreview`) exactly like any other prop.

`SetupNeededNotice` (`src/components/setup-needed-notice.tsx`) is used by
`/admin/page.tsx` too (outside the `(volunteer)` group). Pages inside
`(volunteer)` pass `dictionary={dictionary.setupNeeded}`; `/admin/page.tsx`
renders `<SetupNeededNotice />` with no props at all, relying on the same
English default every other component falls back to — no cookie read, no
i18n import, fully decoupled from the locale system.

### Tutorial data

`src/lib/tutorial-steps.ts` currently mixes translatable copy (`title`,
`term`, `description`) with layout-only metadata (`highlight`, `columns`,
per-item `span`). Splitting these: `TUTORIAL_STEPS` keeps only the layout
metadata (`highlight`, `columns`, and an `itemSpans: boolean[]` parallel to
that step's items), and the text itself moves into
`dictionary.tutorial.steps[stepIndex]` (`title`, `items[].term`,
`items[].description`). `Tutorial` zips the two by index. `TutorialPreview`
reuses several *other* namespaces' exact strings for the parts of its mockup
that mirror real UI (`dialer.nextContactButton`, `contactCard.eyebrow`,
`contactCard.callButton`, `callControls.mute`, `feedbackForm.submitButton`,
etc.) rather than duplicating them, so the mockup can't drift from the real
copy. Its handful of purely-decorative sample values (a placeholder name
like "Jane D.", a placeholder city) stay hardcoded — they're example data,
not app copy, and don't need translation.

### Route group & layout

- New `src/app/(volunteer)/` route group holds `page.tsx`, `welcome/`,
  `tutorial/`, `test-setup/`, `dialer/` exactly as they exist today (route
  groups don't affect the URL, so `/`, `/welcome`, `/tutorial/[step]`,
  `/test-setup`, `/dialer` are unchanged).
- `src/app/(volunteer)/layout.tsx`: calls `getLocale()` (not the full
  dictionary — it renders no translated text of its own) and renders
  `<LanguageToggle currentLocale={locale} />` above `{children}`, so the
  toggle appears consistently on every page in scope, including sign-in.
  The root `<html>` element (`src/app/layout.tsx`) stays hardcoded
  `lang="en"` — it also wraps `/admin`, which never changes locale — so
  this layout instead wraps `{children}` in a `<div lang={locale}>`,
  correctly scoping the `lang` attribute to the volunteer-facing content
  the cookie actually governs, without stamping `lang="fr"` on English
  admin pages for a browser that happens to carry the cookie from a
  previous volunteer session.
- `LanguageToggle` (`src/components/language-toggle.tsx`, `"use client"`):
  two small EN/FR controls (language codes and the group's `aria-label` are
  hardcoded, not translated — a language switcher's own labels don't need
  translating); on click calls the `setLocale` server action, then
  `router.refresh()` to re-render the current route with the new cookie
  value — consistent with these pages already declaring `dynamic =
  "force-dynamic"`.

## Phasing

1. **This pass:** all of the above, with `en.json` as the only dictionary.
   Every in-scope string moves from hardcoded JSX/data into dictionary
   lookups; visible behavior and copy are unchanged. `LanguageToggle` ships
   fully wired (cookie, `router.refresh()`, persistence) but only "en" has
   real content yet — selecting "fr" shows the same English strings until
   phase 2 lands `fr.json`.
2. **Follow-up:** write `fr.json` with real French translations (done
   directly, not machine-placeholder text), at which point the toggle
   becomes fully functional.

## Known limitations (carried into phase 2)

Found during this pass's final review — real gaps, but ones that can't
actually manifest until `fr.json` exists, so they're recorded here rather
than fixed now (fixing them would mean guessing at fr.json's shape early,
or expanding this pass's scope past "wire the dictionary through with no
visible change"):

- **Server-supplied error strings shadow their dictionary fallback.**
  Several error paths follow the shape `throw new Error(result.error ||
  strings.errors.someKey)` (`PasswordForm`, several places in `Dialer`), but
  the API routes they call (`/api/auth/login`, etc.) always return an
  English `error` string, which wins the `||` every time. Once `fr.json`
  translates `someKey`, that translation will never actually render for a
  French volunteer — including for the single most common error in the
  app, an incorrect sign-in password. Fixing this means either having the
  affected API routes return stable error codes the client maps through
  the dictionary itself, or (for sign-in specifically, where the client
  already pre-validates name/password presence) dropping the `result.error
  ||` fallback entirely. Same issue applies to `(volunteer)/dialer/page.tsx`'s
  campaign-unavailable panel, which renders an untranslated
  `{error.message}` from the service layer next to a translated
  `{strings.instructions}`.
- **`tutorial.steps` has no cross-locale shape guard.** `Tutorial` indexes
  `dictionary.tutorial.steps[step - 1]` and trusts `TUTORIAL_STEPS.length`
  (a separate, code-side source) for range validation. When `fr.json` is
  written, a `steps` array with a different length or an `items` array
  that doesn't match `itemSpans`' length for some step would ship green
  (today's tests only check `"en"`) and crash `/tutorial/[step]` at
  runtime. Phase 2 should add a test that asserts this shape across every
  locale in `dictionaries.ts`, not just English.
- **Tutorial prose repeats button copy as independent dictionary entries**
  (`tutorial.steps[1].items[3].term` is the literal string
  `"Skip — return to pool"`, matching `contactCard.skipButton` by
  coincidence of authorship, not by reference). `TutorialPreview` was
  deliberately built to reuse the real keys so its mockup can't drift: the
  step-by-step instructions next to it were not, so a French translation
  could describe a button using different wording than the button itself
  shows. Worth a handful of equality assertions once `fr.json` exists to
  catch this before it ships.

## Testing

Because `dictionary` defaults to English on every component, every existing
test (`dialer.test.tsx`, `feedback-form.test.tsx`, `landing.test.tsx`,
`password-form.test.tsx`, `test-call.test.tsx`, `welcome.test.tsx`,
`tutorial.test.tsx`, `contact-card.test.tsx`, and any others rendering an
in-scope component) needs **no changes at all** — the displayed text is
byte-identical to today's hardcoded strings, and none of them pass a
`dictionary` prop, so they all fall through to the same default a real
English-locale request would resolve to.

New tests: `dictionaries.ts` (`hasLocale`/`getDictionary`), `locale.ts`
(`getLocale` defaulting behavior), and `LanguageToggle` (renders both
options, calls the server action and refreshes on click).

No test coverage for translation *content* correctness (that's a
human-review concern for `fr.json` in phase 2, not something a unit test can
meaningfully assert).
