# Suite de l'orchestration (reprise)

## En pause (2026-10-21) — travail non commité, à reprendre tel quel
- Worktrees serveur (branches `worktree-agent-*` dans `.claude/worktrees/`) : analytics (~15 %), RGPD/rétention/SaaS + 2 correctifs auth (~55 %). À finir puis fusionner dans main.
- Main checkout, non commité : `apps/dashboard` (Organisation/Paramètres, ~70 %) ; `deploy/` + Dockerfile (infra ~20 % : manquent CI, k6, README, docs/install.md, docs/privacy/).
- Sécurité auth (à vérifier à la fusion du worktree RGPD/SaaS) : aucune liaison OIDC automatique vers un compte local à mot de passe/TOTP ou à e-mail non vérifié (pré-détournement de compte) ; claim `typ` session/oidc-state.

## Écarts dashboard ↔ serveur à combler (après fusion phase B)
- Serveur : endpoint de désactivation TOTP ; renvoi d'invitation ; lien e-mail d'invitation `/invitations/accept?token=` → aligner sur la route dashboard `/invitation/:token` ; `/usage` en série temporelle (par jour) ; `GET /projects/:id/events` (fourni par l'agent analytics ?).
- Dashboard : après inscription, la redirection vers /projects ne se fait pas (session créée, reste sur /login) — à reproduire et corriger ; parcours login/invitation non testés en navigateur. Le modèle API est en camelCase (`publicKey`, `allowedOrigins`, `organizationId`).

## À la fusion du worktree analytics
- Brancher `COHORT_LOOKUP` (FlagsModule, interface `CohortLookup`) sur `CohortsService` via `useExisting` ; l'ingestion garde sa requête groupée sur `cohort_members`.
- Filtres sessions navigateur/appareil/URL/flag = `EXISTS` sur events : vérifier le coût au volume de référence.

## Phases restantes
- B : server-analytics (Sonnet), server-features flags/expériences/consent/RGPD/rétention/audit + validation safe-regex des flags (Sonnet), infra Docker/CI/k6/docs (Haiku)
- C : 3 agents dashboard (sessions/player/events/erreurs/heatmaps ; analytics ; flags/expériences/consentement/settings/org)
- D : revue Opus (code-review + apple-design), corrections
- Option : proxy d'assets pour le player (img-src/font-src externes)
