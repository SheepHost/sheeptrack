# Suite de l'orchestration (reprise)

## En cours au moment de l'arrêt (vérifier l'état sur disque, non commité)
- apps/server : socle serveur (agent Opus) — vérifier build/tests puis commiter
- apps/dashboard : socle Angular (agent Sonnet) — vérifier build puis commiter

## Correctifs sécurité Android à faire (revue automatique)
1. Client.kt : serverFlags indexés par distinct_id ; reset()/identify() vident serverFlags + flags-server.json et refetch ; ignorer une réponse si l'id a changé.
2. Client.kt : fetchServerFlags seulement si consentement personnalisation/analytics ; écrire flags-server.json seulement si persistent() ; supprimer au retrait.
3. Triggers.kt : compiler les regex une fois dans ReplayTriggers.from, ignorer les invalides, matcher hors main thread.

## Phases restantes
- B : server-analytics (Sonnet), server-features flags/expériences/consent/RGPD/rétention/audit + validation safe-regex des flags (Sonnet), infra Docker/CI/k6/docs (Haiku)
- C : 3 agents dashboard (sessions/player/events/erreurs/heatmaps ; analytics ; flags/expériences/consentement/settings/org)
- D : revue Opus (code-review + apple-design), corrections
- Option : proxy d'assets pour le player (img-src/font-src externes)
