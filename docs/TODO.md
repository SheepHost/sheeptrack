# Suite de l'orchestration (reprise)

## En cours au moment de l'arrêt (vérifier l'état sur disque, non commité)
- apps/server : socle serveur (agent Opus) — vérifier build/tests puis commiter
- apps/dashboard : socle Angular (agent Sonnet) — vérifier build puis commiter

## Phases restantes
- B : server-analytics (Sonnet), server-features flags/expériences/consent/RGPD/rétention/audit + validation safe-regex des flags (Sonnet), infra Docker/CI/k6/docs (Haiku)
- C : 3 agents dashboard (sessions/player/events/erreurs/heatmaps ; analytics ; flags/expériences/consentement/settings/org)
- D : revue Opus (code-review + apple-design), corrections
- Option : proxy d'assets pour le player (img-src/font-src externes)
