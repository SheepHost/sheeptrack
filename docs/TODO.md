# Suite

## État (2026-11-01)
Phases A à C terminées et fusionnées dans main (serveur, SDK, dashboard, infra). Build, tests unitaires et e2e serveur verts.

## Fait récemment
- Écarts dashboard ↔ serveur comblés : désactivation TOTP, renvoi d'invitation, lien d'invitation `/invitation/:token`, `/usage` avec série `daily`, liaison OIDC, redirection après inscription (étape « vérifiez votre boîte mail »).
- FR-RPW-14 : événement `$errorclick`, marqueur dans le player, filtre `errorClick` sur les sessions de replay.
- Réconciliation S3 et export d'organisation en streaming (mémoire bornée).
- Bundle initial du dashboard sous le budget (dictionnaires i18n chargés à la demande).

## À faire
- Phase D : revue Opus (code-review + apple-design), corrections.
- Perf analytics (NFR-05) : tout < 2 s au volume de référence sauf la web analytics (≈ 2 à 2,5 s, pistes : table de faits par session ou ClickHouse) ; voir docs/perf.md et docs/ops.md. Migrations `analytics_perf` et `replay_chunks_s3_key_idx` : index à créer avec `CONCURRENTLY` sur une grosse base.
- Heatmaps de frustration : replier `$errorclick` dans `analytics/sql/events.ts` et supprimer la copie `heatmaps/frustration.ts`.
- TOTP : la désactivation n'invalide pas les autres sessions (JWT sans état) ; pas de codes de secours.
- `daily.flag_evaluations` vaut toujours 0 (compteur mensuel seulement) ; `daily` est recalculé à chaque requête.
- Export RGPD par personne (`gdpr.service.ts`) encore en mémoire ; `retention.service` et `purge.service` chargent tous les projets.
- Export d'organisation : transaction ouverte pendant l'upload (délai 600 s) ; migration `replay_chunks_s3_key_idx` non concurrente, à créer avec `CONCURRENTLY` sur une grosse base.
- Parcours OIDC (liaison, succès du TOTP après OIDC) non vérifiés avec un vrai fournisseur.
- Les analyses sont en POST : le test de fuite (GET seulement) ne les couvre pas, l'isolation est vérifiée dans analytics.e2e.
- Option : proxy d'assets pour le player (img-src/font-src externes).
