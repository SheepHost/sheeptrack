# Suite de l'orchestration (reprise)

## En cours au moment de l'arrêt (vérifier l'état sur disque, non commité)
- apps/server : socle serveur (agent Opus) — vérifier build/tests puis commiter
- apps/dashboard : socle Angular (agent Sonnet) — vérifier build puis commiter

## Correctifs sécurité Android à faire (revue automatique)
1. Client.kt : serverFlags indexés par distinct_id ; reset()/identify() vident serverFlags + flags-server.json et refetch ; ignorer une réponse si l'id a changé.
2. Client.kt : fetchServerFlags seulement si consentement personnalisation/analytics ; écrire flags-server.json seulement si persistent() ; supprimer au retrait.
3. Triggers.kt : compiler les regex une fois dans ReplayTriggers.from, ignorer les invalides, matcher hors main thread.

4. Client.kt [HIGH] : consentEnabled doit valoir true si l'objet consent est absent (fail closed) ; valider le schéma de config avant cache.
5. Client.kt : saveState() après retrait de personalization ; vérifier allowed("personalization") à la restauration.
6. Replay.kt : ne jamais capturer une fenêtre FLAG_SECURE (tous niveaux d'API, y compris fallback draw).
7. Replay.kt : ignorer/masquer les touches tombant dans une zone masquée.
8. Replay.kt : masquer WebView par défaut et TextView password (inputType/transformationMethod).
9. Transport.kt : refuser http:// hors build debuggable.

## Correctifs sécurité SDK web à faire (revue automatique)
1. replay.ts scrubEvent : nettoyer aussi `href` des événements rrweb type 4 (meta).
2. replay.ts : retrait du consentement replay = arrêt SANS flush (vider buf/pending, stopper pump) ; flush seulement pour pause().
3. debug.ts : passer filename, et les URL dans message/stack, par cleanUrl(…, drop).
4. index.ts : consentement stocké considéré inconnu tant que la config n'est pas chargée (ou config en cache de même version) ; jamais activer les scripts bloqués avec cfg null.
5. index.ts : passer un getter `() => drop()` à installDebug pour appliquer ignore_url_params distants.

## Phases restantes
- B : server-analytics (Sonnet), server-features flags/expériences/consent/RGPD/rétention/audit + validation safe-regex des flags (Sonnet), infra Docker/CI/k6/docs (Haiku)
- C : 3 agents dashboard (sessions/player/events/erreurs/heatmaps ; analytics ; flags/expériences/consentement/settings/org)
- D : revue Opus (code-review + apple-design), corrections
- Option : proxy d'assets pour le player (img-src/font-src externes)
