import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Version of the web SDK this instance serves: its package.json is next to the bundles in the image (SDK_DIR), one level above them in the repository. */
export function sdkVersion(sdkDir = fileURLToPath(new URL('../../../../packages/sdk-web/dist', import.meta.url))): string {
  const file = [join(sdkDir, 'package.json'), join(sdkDir, '../package.json')].find((f) => existsSync(f));
  const pkg = file ? (JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string }) : {};
  return pkg.name === '@sheeptrack/web' && pkg.version ? pkg.version : 'latest';
}

/**
 * /llms.txt: installation guide written for coding agents (Claude Code, Cursor, …), with this instance's URL filled in.
 * Keep in sync with packages/sdk-web/src/index.ts (InitOptions, exports) and sdks/android/README.md.
 */
export const llmsTxt = (host: string, sdkVersion: string) => `# SheepTrack

> Privacy-first product analytics: events, session replay, errors, feature flags, experiments and a consent banner.
> This instance: ${host}

Instructions for a coding agent asked to add SheepTrack to an existing project. Follow them in order and do not invent options.

## 1. What you need from the user

- The project **public key** (\`pk_…\`), from ${host}/settings/install. It is public (shipped in the page), not a secret.
- The **site origins** (\`https://www.example.com\`, dev server such as \`http://localhost:5173\`). They must be listed in
  ${host}/settings/project > Allowed origins, otherwise browsers get \`403 Origin not allowed\`. You cannot change this list
  with the public key: ask the user to add them, then verify with step 5.
- The **host**: ${host}, unless the project has an active custom tracking domain (such as \`https://stats.example.com\`, shown in the
  snippet of ${host}/settings/install). In that case use that domain wherever the SDK host goes below (script URL, \`data-host\`,
  \`host\` option, doctor and test requests): it only serves the SDK and ingestion, everything else stays on ${host}.

## 2. Detect the stack and pick one integration

| Stack (how to detect) | Integration | Where to call init |
|---|---|---|
| Plain HTML, server templates (no package.json, or no bundler) | script tag | \`<head>\` of every page |
| Vite + React (\`vite.config.*\`, \`react\`) | npm | \`src/main.tsx\`, before \`createRoot\` |
| Next.js (\`next\` in package.json) | npm | a client component (\`'use client'\`) mounted in the root layout, inside \`useEffect\` |
| Angular (\`angular.json\`) | npm | \`src/main.ts\`, before \`bootstrapApplication\` |
| Vue / Nuxt (\`vue\`, \`nuxt\`) | npm | \`src/main.ts\` before \`app.mount\`; Nuxt: a \`plugins/sheeptrack.client.ts\` plugin |
| Astro (\`astro.config.*\`) | npm | a \`<script>\` in the base layout |
| SvelteKit (\`@sveltejs/kit\`) | npm | \`src/hooks.client.ts\` |
| Android (\`build.gradle*\` with \`com.android.application\`) | Kotlin SDK | \`Application.onCreate()\` |

Call \`init\` exactly once, in the browser only. On the server (SSR) \`init\` is a no-op, but keep it out of server-only code paths.

## 3. Install

### Script tag

\`\`\`html
<script src="${host}/sdk/sheeptrack.js" data-key="pk_xxx" data-host="${host}" defer></script>
\`\`\`

Optional attributes: \`data-env="dev"\` (default: the project's "Default environment"). The script defines \`window.SheepTrack\` (same API as npm); call it as
\`window.SheepTrack?.track('signup_clicked')\`.

### npm (all bundlers)

\`\`\`bash
npm install @sheeptrack/web@${sdkVersion === 'latest' ? sdkVersion : `^${sdkVersion}`}   # or pnpm add / yarn add, matching the project's lockfile
\`\`\`

\`\`\`ts
import { init } from '@sheeptrack/web';
init(PUBLIC_KEY, { host: HOST, environment: 'prod', release: APP_VERSION });
\`\`\`

Read the key and host from public environment variables, named after the framework convention, and add them to \`.env\`
(and \`.env.example\` without the value if the project has one):

| Framework | Variables |
|---|---|
| Vite (React, Vue, Svelte) | \`VITE_SHEEPTRACK_KEY\`, \`VITE_SHEEPTRACK_HOST\` -> \`import.meta.env.VITE_…\` |
| Next.js | \`NEXT_PUBLIC_SHEEPTRACK_KEY\`, \`NEXT_PUBLIC_SHEEPTRACK_HOST\` -> \`process.env.NEXT_PUBLIC_…\` |
| Astro | \`PUBLIC_SHEEPTRACK_KEY\`, \`PUBLIC_SHEEPTRACK_HOST\` -> \`import.meta.env.PUBLIC_…\` |
| Nuxt | \`NUXT_PUBLIC_SHEEPTRACK_KEY\`, \`NUXT_PUBLIC_SHEEPTRACK_HOST\` -> \`useRuntimeConfig().public\` |
| Angular | \`src/environments/environment*.ts\`: \`sheeptrack: { key, host }\` |

Use \`environment: 'dev'\` for development builds so test traffic stays out of production reports.

Next.js App Router example:

\`\`\`tsx
// app/sheeptrack.tsx
'use client';
import { useEffect } from 'react';
import { init } from '@sheeptrack/web';
export function SheepTrack() {
  useEffect(() => { init(process.env.NEXT_PUBLIC_SHEEPTRACK_KEY!, { host: process.env.NEXT_PUBLIC_SHEEPTRACK_HOST! }); }, []);
  return null;
}
// app/layout.tsx: render <SheepTrack /> inside <body>
\`\`\`

### Android (Kotlin)

\`\`\`kotlin
// Application.onCreate()
SheepTrack.init(this, "pk_xxx", Options(host = "${host}"))
\`\`\`

Every request carries \`X-App-Id: <applicationId>\`: the user must add it in Settings > Project > Allowed app ids.

## 4. API (complete list, do not call anything else)

\`\`\`ts
init(publicKey: string, options: {
  host: string;                       // required: ${host}
  environment?: 'prod' | 'dev';       // default: the project's "Default environment" setting
  release?: string;                   // app version, attached to errors
  autocapture?: boolean; pageviews?: boolean; errors?: boolean; network?: boolean; vitals?: boolean; frustration?: boolean; // default true
  console?: ('log' | 'info' | 'warn' | 'error' | 'debug')[] | false; // default ['warn', 'error']
  sensitiveParams?: string[];         // extra query params stripped from recorded URLs
  debug?: boolean;                    // default false: explains in the browser console why events do not arrive (development only)
}): void
track(event: string, properties?: Record<string, unknown>): void
identify(userId: string, traits?: Record<string, unknown>): void // after login; needs the "personalization" consent
reset(): void                          // on logout
optIn(categories?: string[]): void; optOut(): void; consent.open(): void   // "Manage cookies" link
consent.get(): Record<string, boolean> | null; consent.onChange(callback): () => void // >= 0.2.0, null = no choice yet
flags.isEnabled(key): boolean; flags.getVariant(key); flags.getPayload(key); flags.reload(); flags.onChange(callback): () => void
replay.pause(); replay.resume()        // around sensitive screens
\`\`\`

Page views, clicks, errors, failed requests, web vitals, rage/dead clicks are captured automatically: do not add \`track\`
calls for them. HTML attributes: \`data-pt-event="name"\` (track a click without code), \`data-pt-mask\` (mask text in replay),
\`data-pt-block\` (hide an element from replay). Mask or block every element showing personal data.

Consent banner (shown by the SDK when a banner is published in the dashboard). Everything below needs @sheeptrack/web >= 0.2.0 (the strict exempt measurement needs a version after 0.10.x);
0.1.0 only has optIn, optOut, consent.open and data-pt-category. Check the installed version in package.json and upgrade if older than ${sdkVersion === 'latest' ? 'the latest one' : sdkVersion}.
- With the "exempt from consent" setting on, a strict anonymous measurement runs in memory until the visitor accepts audience measurement, and goes on after a refusal, unless the browser sends GPC or Do Not Track or the visitor refuses it too (\`SheepTrack.optOut()\`, or the banner's own small control). Strict means page views, clicks and scroll depth only: no custom events (track, data-pt-event), errors, console, network, web vitals, replay or identify, flags give their default, no campaign parameters, referrer cut to its site. Custom events sent before consent are dropped, not sent later.
- Withdrawal must stay possible at any time. Once a choice exists the SDK shows a small floating "Manage my cookies" button;
  replace it with a link in the site footer carrying \`data-pt-consent-open\` (\`<a href="#" data-pt-consent-open>Manage my cookies</a>\`),
  which reopens the preferences without code and hides the floating button. Never pre-accept, auto-accept or hide the banner.
- The banner already takes the page font, text/background colours and first button colour. To match the brand exactly, set CSS
  variables on \`:root\` (no other styling hook exists, the banner lives in a Shadow DOM): \`--pt-primary\`, \`--pt-primary-text\`,
  \`--pt-bg\`, \`--pt-text\`, \`--pt-border\`, \`--pt-font\`, \`--pt-radius\`. Colours set in the dashboard override them.
- Third-party scripts that need consent: \`<script type="text/plain" data-pt-category="marketing" src="...">\`.
- Tools loaded from npm or injected in JS (PostHog, gtag, Meta/TikTok pixels): gate them on \`consent.get()\` and
  \`consent.onChange(c => ...)\` (or \`addEventListener('pt:consent', e => e.detail)\` before the SDK loads) instead of a second
  banner. \`get()\` is null until the visitor chooses; \`onChange\` fires on each change, not on subscribe.

Reserved event names (sent by the SDK, never use them): \`$pageview\`, \`$screen\`, \`$autocapture\`, \`$rageclick\`, \`$deadclick\`,
\`$errorclick\`, \`$error\`, \`$console\`, \`$network\`, \`$web_vitals\`, \`$scroll_depth\`, \`$identify\`, \`$feature_flag_called\`, \`$session_end\`.

## 5. Verify

\`\`\`bash
curl "${host}/i/v1/doctor?key=pk_xxx&origin=https://www.example.com"
\`\`\`

JSON \`{ ok, checks: [{ id, ok, message, fix? }] }\` for the key, the origin, the consent banner and the first event received.
Apply each \`fix\`, load a page of the site, and run it again until \`ok\` is true. In the browser network panel,
\`POST ${host}/i/v1/events\` must answer 202 (401 = wrong key, 403 = origin not allowed).

## 6. Suggest business events (optional, ask before adding)

Read the code for the key user actions (sign-up, login, checkout, plan change, invitation, main feature use) and propose
a short list. Conventions: \`snake_case\`, \`object_action\` (\`signup_completed\`, \`plan_upgraded\`, \`invoice_downloaded\`),
past tense, at most ~20 events. Properties: small, non-personal values (\`plan: 'pro'\`, \`items: 3\`). Never send e-mails,
names, phone numbers, addresses, free text typed by the user, tokens or ids from third parties.

## Reference

- REST API (private keys \`sk_…\` in \`Authorization: Bearer\`, scopes \`read\`/\`write\` or per area such as \`flags:write\`, rate limit per key with RateLimit-* headers): ${host}/api/docs, OpenAPI JSON ${host}/api/v1/openapi.json
- MCP server (Streamable HTTP, same private keys, enable it in ${host}/settings/mcp; tools, resources and prompts follow the key's scopes): ${host}/mcp
- Guides: ${host}/help
`;
