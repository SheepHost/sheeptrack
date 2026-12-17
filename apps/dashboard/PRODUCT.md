# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Self-hosting developers, product teams, and DevOps**: Engineers and tech teams who self-host their analytics stack (Dokploy, Docker) and need to monitor product KPIs, inspect session replays to diagnose bugs, track user funnels and retention, and roll out feature flags across web and mobile.
- **Enterprise compliance teams and external auditors**: Stakeholders requiring rigorous GDPR compliance, consent verification, zero third-party data leakage (client-side masking), and role-based access control.

## Product Purpose

SheepTrack Dashboard is the single-pane-of-glass administrative and analytical interface for SheepTrack. It provides fast, privacy-respecting product analytics, session replay investigation, and feature flag management without the resource overhead, licensing gates, or third-party data risks of traditional SaaS platforms. Success means a team can deploy the stack in under 15 minutes, inspect user behaviors with high fidelity, and maintain full data sovereignty.

## Positioning

An ultra-lightweight, self-hosted product analytics and session replay dashboard operating on a minimal footprint (2 containers: NestJS backend + PostgreSQL 17, plus external S3 / RustFS) with out-of-the-box unlimited multi-project support, zero per-seat or per-event licensing fees, and native GDPR privacy guarantees.

## Operating Context

- Web application accessed via desktop and mobile browsers, served by the NestJS backend (`apps/server`) at `/` and communicating with the REST API at `/api/v1`.
- Interfaces with the sandboxed session replay player iframe (`packages/player`) for safe event replay without executing malicious scripts.
- Used in operational rituals: triaging production bugs via session replay, analyzing conversion drops in funnels, managing feature flag rollouts, auditing user consents, and administrating organizations and team access.

## Capabilities and Constraints

- **Confirmed Capabilities**:
  - Analytical overviews, custom event tracking, trends, and real-time activity.
  - Funnels (conversion analysis), Retention cohorts, and Sankey user paths (correlation and lifecycle).
  - Session replay with event timeline, DOM player sandbox, and rage click/dead click detection.
  - Feature flag management, targeting rules, and experiment evaluation.
  - Organization multi-tenancy, project management, API key rotation, data retention settings, and audit logs.
  - Security: Two-factor authentication (TOTP), email verification, and session management.
  - Comprehensive in-app help guides and interactive documentation.
- **Technical Constraints**:
  - Built with Angular 22 standalone components, RxJS, and strict typing.
  - Multi-lingual support (French `fr` and English `en`).
  - Strict sandboxing for session replay; no untrusted script execution.
  - High performance and low memory footprint; avoid heavy third-party charting bloat.
- **Terminology**:
  - *Projects*, *Organizations*, *Sessions*, *Events*, *Replay*, *Funnels*, *Paths*, *Retention*, *Feature Flags*, *GDPR Consent* (the French interface uses *Projets*, *Organisations*, *Sessions*, *Événements*, *Replay*, *Entonnoirs*, *Parcours*, *Rétention*, *Feature Flags*, *Consentement RGPD*).

## Brand Commitments

- **Name**: SheepTrack (written as a single word, capital S and capital T).
- **Mark**: The double split-hoof track in diagonal forward progression. Two hoof prints, each with two narrow pointed hooves. No drawn sheep, no folk ornaments, no gradients, glassmorphism, or 3D effects.
- **Colors** (Fusion identity, details in `DESIGN.md`):
  - Brand mark: teal (`#006A6E` light / `#3ED6D0` dark, `--primary-text`). The interface accent is the same teal (`--primary`, `#007C80` light for fills).
  - Wordmark and text: true black and true white (`#000000` / `#FFFFFF`), neutral greys only.
  - Red (`#D70015` light / `#FF453A` dark, `--danger`) for errors, alerts and destructive actions only, never in the logo.
- **Typography**: the Apple system face (SF Pro) first, then the self-hosted Inter Variable, for UI and wordmark; a system monospace, then the self-hosted JetBrains Mono, for code, API keys and monospaced data. No font CDN.
- **Tone of Voice**: Clear, sober, technical, and precise. Free of marketing fluff.

## Evidence on Hand

- Brand guide and vector assets in `docs/brand/` (`BRAND.md`, `logo.svg`, `logo-mark.svg`, `logo-mono.svg`).
- Complete technical and product specification in `docs/specification.md`.
- System architecture blueprint in `docs/ARCHITECTURE.md`.
- GDPR compliance templates in `docs/privacy/`.
- Full Angular 22 codebase in `apps/dashboard/src/app`.

## Product Principles

- **Operational clarity over decorative excess**: Dense, readable data tables, immediate scannability, and instant keyboard shortcuts outrank decorative styling.
- **Privacy and sovereignty by design**: Consent tracking, client-side data masking, and local data residency are first-class architectural guarantees.
- **Frugal, responsive performance**: Minimal bundle sizes, fast initial rendering, and robust responsiveness across all device sizes.
- **Trust through deterministic precision**: Exact timestamps, reliable event filters, and uncompromised replay fidelity.

## Accessibility & Inclusion

- WCAG 2.1 AA compliance across light and dark modes.
- Full keyboard operability, including global command palette (`Ctrl/Cmd + K`).
- Semantic HTML and ARIA landmarks throughout shell and navigation.
- Strict adherence to `prefers-reduced-motion` (reduced transition durations from 900ms to 120ms without spatial movement).
