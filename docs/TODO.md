# Suite de l'orchestration (reprise)

## En pause (2026-10-21) — travail non commité, à reprendre tel quel
- Worktrees serveur (branches `worktree-agent-*` dans `.claude/worktrees/`) : analytics (~15 %), À finir puis fusionner dans main.
- Main checkout, non commité : `apps/dashboard` (Organisation/Paramètres, ~70 %) ; `deploy/` + Dockerfile (infra ~20 % : manquent CI, k6, README, docs/install.md, docs/privacy/).
- Dashboard à ajouter : bannière d'accès support (`/me.support`), écrans vérification d'e-mail et TOTP après OIDC (`/?totp=required`), liaison OIDC explicite (`POST /me/oidc/link`).
- Ops : réconciliation S3 et export d'org tamponnés en mémoire (OK au volume de référence, à revoir au-delà).

## Écarts dashboard ↔ serveur à combler (après fusion phase B)
- Serveur : endpoint de désactivation TOTP ; renvoi d'invitation ; lien e-mail d'invitation `/invitations/accept?token=` → aligner sur la route dashboard `/invitation/:token` ; `/usage` en série temporelle (par jour) ; `GET /projects/:id/events` (fourni par l'agent analytics ?).
- Dashboard : après inscription, la redirection vers /projects ne se fait pas (session créée, reste sur /login) — à reproduire et corriger ; parcours login/invitation non testés en navigateur. Le modèle API est en camelCase (`publicKey`, `allowedOrigins`, `organizationId`).

## Perf analytics (NFR-05) à traiter
- Hors 2 s au volume de référence (2,94 M événements/30 j) : rétention 2,1-2,3 s, tendance 3 séries 2,8 s, funnel souple+breakdown 2,4 s, stickiness 2,5 s ; très lents : parcours 8,3 s, lifecycle 7,3 s, web analytics 14,2 s → préagrégats ou ClickHouse (porte G2) ; régler shared_buffers / workers en prod.
- Les analyses sont en POST : le test de fuite (GET seulement) ne les couvre pas, isolation vérifiée dans analytics.e2e.
- Clics provoquant une erreur (FR-RPW-14) non détectés.

## Phases restantes
- B : server-analytics (Sonnet), server-features flags/expériences/consent/RGPD/rétention/audit + validation safe-regex des flags (Sonnet), infra Docker/CI/k6/docs (Haiku)
- C : 3 agents dashboard (sessions/player/events/erreurs/heatmaps ; analytics ; flags/expériences/consentement/settings/org)
- D : revue Opus (code-review + apple-design), corrections
- Option : proxy d'assets pour le player (img-src/font-src externes)
