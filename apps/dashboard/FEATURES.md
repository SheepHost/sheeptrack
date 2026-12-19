# Dashboard: conventions for feature agents

Frozen (do not edit): `src/app/app.routes.ts`, `src/app/shell/*`, `src/styles/*`, `src/app/ui/*` (ask the orchestrator for kit changes).
Yours: `src/app/features/<name>/` only, plus keys in `src/app/i18n/{fr,en}.json`.

## Build / run
Angular 22 needs Node >= 22.22.3 or >= 24.15. `pnpm --filter @sheeptrack/dashboard build` -> `apps/dashboard/dist` (served by the server). `pnpm --filter @sheeptrack/dashboard test` (vitest). Dev: `pnpm --filter @sheeptrack/dashboard start` (proxies `/api` to :3000). Kit demo: `/dev/kit`.

## Routes
Each feature exposes `features/<name>/<name>.routes.ts` (default export `Routes`). Add child routes there (e.g. `{ path: ':id', loadComponent }`). Route params and query params bind to `input()`s (`withComponentInputBinding`). Pages sit inside the shell: root element `<div class="page">` with `<div class="page-head"><h1>`.

## Global filters (FR-UI-03)
`inject(GlobalFilters)`: `filters.value()` signal -> `{ org, project, range, from, to, env, version }` (all in the URL; `env` is `prod`/`dev`/null = all). Change with `filters.set({ env: 'prod' })` (merges, keeps your own query params). Re-fetch inside an `effect`/`resource` reading `filters.value()`. `Workspace` gives `ws.org()`, `ws.project()`, `ws.projects()`. Links to other views: `[queryParams]="filters.params()"`. Convert range to dates yourself from `range` / `from` / `to`.

## API client
Call `HttpClient` with `apiUrl('/projects/' + id + '/sessions')` (`core/api.ts`); the interceptor adds cookies, `X-CSRF-Token` (from the `csrf` cookie), offline tracking and 401 handling. Put typed calls in `features/<name>/<name>.api.ts` (`@Injectable({providedIn:'root'})`), types in the same folder (or `core/models.ts` if shared). Existing: `AuthApi`, `OrganizationsApi`, `ProjectsApi` (shapes hand-written, check against `/api/docs-json`; assumed: `/auth/2fa` {code}, list endpoints return plain arrays).

## Roles and capabilities (custom roles)
A member can have a custom role (Organization > Roles, module `custom_roles`): a built-in role minus capabilities (`CAPABILITIES` in `core/models.ts`). Check what the user can do with `inject(Workspace).can('manage_flags')` for the current project, or `orgCan('manage_organization')` for organization pages; both also check the built-in role, and say no while the role is not loaded yet. Hide or disable what the user cannot do (no dead buttons) and do not send requests the server would refuse: wrap page content in `@if (ws.can(...))` and gate the loaders too, because projected content is created even when a gate hides it. `<st-project-gate capability="view_replays">` shows the explanation; `deniedText(t, restriction, cap)` (`features/observe/denied.ts`) gives the sentence for your own notices. A 403 `capability_required` that still gets through shows a toast naming the refused action (`capability.denied`).

Without `view_personal_data`, breakdowns and property filters are personal data: analysis pages use `personalDataGuard(ws, t)` (`features/analytics-shared/personal-data.ts`) to hide those controls, strip them from the query and say so; dashboard widgets that need them show a notice instead of calling the API. Sessions come back without the user (`distinctId: null`, shown as "Hidden user"), the user filter and the share button are hidden, and the cohort editor hides person-property rules.

## Kit (`import { ... } from '../../ui'`)
Selectors: `button[st-button] variant=primary|secondary|ghost|danger` (pill-shaped), `st-toggle` (`[(checked)]`, `[intercept]` + `(requested)` for prod confirmation, `[busy]`), `st-segmented`, `st-select`, `st-input`, `st-badge`, `st-stat`, `st-chart-card [labels] [series] [loading]` (pass `series=[]` while computing; line draws once, then interpolates), `st-table [columns] [rows] [loading] csvName` (custom cell: `<ng-template #stCell let-row let-col="col">`; `<button empty-action>` slot), `st-skeleton [loading]` (wrap content; 150 ms delay / 300 ms min), `st-empty-state`, `st-sheet [(open)] title` (+ `<ng-container sheet-actions>`), `st-confirm-sheet` (prod: `requireText`), `st-date-range`, `st-view-tabs [tabs]` (tabs of a navigation entry that groups views; the shell mounts it, features do not). Filter chips: `<st-select [chip]="true">` and the global `.chips` / `.chip` classes (`aria-pressed` toggle, `aria-expanded` disclosure). `Column.actions: true` makes a table column of row shortcuts shown on hover/focus (always visible on touch). Services: `Toasts.show(msg, 'success'|'error')`, `Commands.list` (palette), `Connectivity`. Use `skeletonGate(() => loading())` for custom placeholders.
Rules: animate only `transform`/`opacity`; use `var(--dur-*)`, `var(--ease)`, `var(--shift-*)` (they collapse under reduced motion), colours/space/radius from tokens, never raw hex; tabular figures (`.num`) for numbers; no motion on scroll/hover of rows; optimistic UI = opacity .7 then animated rollback + toast on failure; never put glass behind data.

## i18n
`const t = inject(I18n).t;` then `{{ t('flags.title') }}`, `t('x', { n: 3 })` for `{n}`. Flat keys, prefix with your feature name, add to BOTH `fr.json` and `en.json`. Numbers/dates: `i18n.number(n)`, `i18n.date(d)`. Missing keys fall back to English, then the key.

## Dates
Lists show `i18n.recent(d)` ("Today, 10:09" / "Yesterday, 10:09", full date beyond) with `i18n.date(d)` in a `title`; detail views keep `i18n.date()`.

## E-mail reports (module `scheduled_reports`)
`features/dashboards/report-schedules.ts` (`st-report-schedules`), opened from the dashboard page by the "Schedule by e-mail" button (writers only). It always lists the schedules of the dashboard (pause or resume, delete with confirmation, last sent, last error); the form to add one, with the "Send me a test now" button, sits inside `st-premium-gate module="scheduled_reports"`, so a lapsed module still shows the list with a warning. Recipients come from `GET .../report-schedules/candidates` (organization members only). The time zone defaults to the browser's. The recipients read the mail in the language saved on their account: `LanguageSync` (`core/language-sync.ts`, shared with alerts) sends the interface language to `PUT /me/language`. Texts: `reports.*` in both i18n files. Logic tests: `report-schedules.spec.ts`; language sync: `core/language-sync.spec.ts`.

## Settings
`Settings` (`core/settings.ts`): `reducedMotion()` signal (user setting wins over OS) - check it before any JS animation. Theme / transparency are handled by CSS via `data-*` on `<html>`.

## Premium modules
Wrap a screen that needs a paid module in `<st-premium-gate module="…">` (`features/organization/premium-gate.ts`): a locked module shows the "Premium module" card. Projected content is still created by the parent while the gate hides it, so a child that fetches on creation must sit in `@if (!ent.locked('…'))` (see the AI summary tab in `session-player.page.ts`). AI session summaries (`ai_replay`): *AI summary* tab of the replay side panel (`sessions/session-ai-summary.ts`), the month's use in *Organization > Usage*, the cap in *Administration > AI summaries* (`admin/admin-ai.page.ts`).
## Billing screens
- Quota banner (`features/quota-banner/`, mounted once in the shell under the toolbar): reads `alerts` of `GET /organizations/:id/billing` (quotas at 80 % or more, the rule of the quota e-mails), amber at 80 %, red at 100 %, links to Organization > Plan (Usage when billing is off). Hidden per viewer (`st.quotaBanner.dismissed` in localStorage) until the alert state changes.
- The user's language (`core/language-sync.ts`, `PUT /me/language`) is also the language of the quota e-mails.
- Credits (`features/organization/organization-credits.ts`, Plan tab under the plans): balance and state, the owner's switch (`PUT …/billing/credits`), rates, this month's extra usage, packs (Stripe Checkout, `?credits=success|cancel` on return), history (`GET …/billing/credits/ledger`, paged). Administration: packs, rates and tax behavior (`admin-credits-settings.ts`), balance and manual adjustment on an organization (`admin-org-credits.ts`).
- Stripe Tax switch in Administration > Billing (asks for confirmation before switching on).

## Alerts (`features/alerts`, paid module `alerts`)
Sidebar entry "Alerts" under "Steer" (`/alerts`, project level). `alerts.page.ts`: the list (state badge, value now and when it was checked, one line per channel with last send or last error, on/off switch, edit, delete with confirmation, "New secret" for a webhook), the empty state, and the locked state. `alert-form.ts`: the create / edit sheet with the live value of the definition (debounced `POST .../alerts/preview`), a "Send a test" button per channel (works before the alert is saved) and per-field errors from the server. `alerts.logic.ts`: draft to request, validation (same bounds as the server), funnels listed from the dashboards' funnel widgets (the alert keeps a copy), error codes to messages. The module is checked through `Entitlements` and `st-premium-gate`: without the module the gate card shows, and the rules that exist stay readable and deletable (they cannot be changed). The webhook secret is shown once in a sheet after create (or "New secret"). `core/language-sync.ts` sends the dashboard language to the server (`PUT /me/language`) so that alert e-mails come in the reader's language.
## Paid modules
Wrap a premium section in `<st-premium-gate module="<key>">` (`features/organization/premium-gate.ts`): locked, it shows the plan or licence call to action; unlocked, its content. Keep reading and removal open when the module is lost, as the server does. Custom tracking domain (`custom_domain`): `features/settings/settings-custom-domain.ts` in *Settings > Installation* (the snippet and agent prompts switch to the active domain), operator side in `features/admin/admin-domains.page.ts` (*Administration > Domains*).
