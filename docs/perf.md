# Performance des analyses (NFR-05)

Cible : p95 < 2 s au volume de référence (2,94 M événements sur 30 jours, 1 projet), PostgreSQL seul (porte G2, pas de ClickHouse).
Mesure : `cd apps/server && node --env-file=.env scripts/seed-volume.mjs --keep --runs 10` (charge ~2,95 M événements, ~6 min), puis
`--reuse --keep [--only <texte>]` pour rejouer sans recharger ; `DIST=../dist-base` mesure une autre version compilée (comparaison avant/après).
Machine de mesure : 12 cœurs, 15 Go, PostgreSQL 17 en Docker, partagée avec d'autres charges (load average 2 à 17) : les chiffres sont des ordres de grandeur, ±20 %.

## Résultats (p50 / p95 en ms)

| Analyse | Avant (réglages par défaut) | Après, réglages par défaut | Après, réglages recommandés (docs/ops.md) |
|---|---|---|---|
| Tendance 1 série + breakdown | 2517 / 2806 | 892 / 980 | 820 / 898 |
| Tendance 3 séries | 3521 / 3585 | 1255 / 1383 | 638 / 672 |
| Tendance 3 séries + comparaison | 3545 / 3609 | 1403 / 1847 | 662 / 734 |
| Tendance total, par heure | 1652 / 1674 | 540 / 659 | 508 / 586 |
| Funnel strict, 4 étapes | 1476 / 1493 | 665 / 707 | 636 / 702 |
| Funnel souple + breakdown | 3054 / 3109 | 1005 / 1106 | 1004 / 1130 |
| Rétention jour | 2828 / 2961 | 961 / 1014 | 1043 / 1315 |
| Rétention semaine | 3307 / 3573 | 1072 / 1199 | 1064 / 1308 |
| Parcours (paths) | 9520 / 9553 | 1483 / 1550 | 1091 / 1253 |
| Cycle de vie | 7823 / 7873 | 907 / 1175 | 1048 / 1210 |
| Stickiness | 2638 / 2671 | 782 / 1056 | 882 / 996 |
| Web analytics | 14565 / 14609 | 2458 / 2983 | 2482 / 3650 |

Seule la web analytics reste à la limite (≈ 2 à 2,5 s, 3,4 s de temps cumulé de ses requêtes) ; voir « Reste à faire ».

## Ce qui a changé

1. **Index couvrants** (migration `20261101000000_analytics_perf`) : `(project_id, name, ts) INCLUDE (organization_id, distinct_id, session_id, environment)` et
   `(project_id, ts) INCLUDE (organization_id, distinct_id, environment)`. `organization_id` est inclus car la politique RLS le filtre : sans lui, chaque ligne
   exige une visite du tas. Les scans par nom d'événement (tendances, funnels, rétention) deviennent des *index-only scans* (VACUUM à jour requis, cf. ops).
   Remplace `events_project_id_name_ts_idx` (mêmes colonnes de tête).
2. **`pageview_facts`** : projection étroite des `$pageview` / `$screen` (chemin, source, pays, navigateur... déjà extraits), tenue **exactement** à jour par
   deux triggers d'instruction sur `events` (insert et delete, tables de transition) : ingestion, effacement RGPD (`DELETE ... distinct_id`), rétention par projet
   et purge d'organisation passent par eux ; `drop_old_event_partitions()` supprime aussi les faits des partitions retirées. Même clé et même RLS que `events`.
   Utilisée par paths et web analytics tant que la requête n'a pas de filtre sur propriété libre (sinon repli sur `events`, mêmes résultats). Surcoût d'ingestion
   mesuré : ~1,2 ms par lot de 100 événements (la moitié en pages vues). `SELECT rebuild_pageview_facts([project])` reconstruit (réparation, appliquée à la migration).
3. **Requêtes réécrites** (sémantique inchangée) :
   - plan orienté hachage (`preferHash` : `enable_sort`/`enable_mergejoin` off dans la transaction) : le planificateur ne sait pas estimer le nombre de groupes de
     `COALESCE(il.distinct_id, e.distinct_id)` et triait/fusionnait un million de lignes ;
   - utilisateurs distincts par **masque de bits** (un `bigint` par utilisateur, bit i = actif dans le bucket i, ≤ 62 buckets, `bit_or` pré-agrégeable par les workers,
     agrégation par id brut puis par id unifié) : tendances `unique`, séries web, cycle de vie, stickiness. Au-delà de 62 buckets, repli sur l'ancien chemin ;
   - tendances : plus de double CTE matérialisée, un seul passage par série (`GROUPING SETS`) ;
   - funnel : valeur de breakdown de l'événement le plus ancien par jointure sur son horodatage au lieu d'un `array_agg ... ORDER BY` (tri de tous les événements) ;
   - parcours : un seul passage de fenêtre (`lag`/`lead` + compteur) détecte les « runs » de pages identiques consécutives, plus de 5 fenêtres enchaînées ; 4 shards de
     sessions (hash) exécutés en parallèle et additionnés ; collation `"C"` pour les tris d'identifiants (tri binaire, ~1,5× plus rapide) ; tri total `ts, id` (résultats déterministes) ;
   - web analytics : 4 requêtes indépendantes en parallèle (sessions/rebond, série, pages d'entrée, dimensions). Classement des 10 premières valeurs par vues, puis visiteurs
     distincts des seules valeurs retenues via un masque de bits par dimension.
4. `st_url_path` / `st_url_host` (fonctions SQL immuables) remplacent l'expression en ligne : une seule définition pour les requêtes brutes et la projection.

## Vérification d'équivalence

- `src/e2e/analytics-perf.e2e.ts` : faits = lignes reconstruites (trigger vs `rebuild_pageview_facts`), insert/erase/rétention, web et paths identiques via faits ou via
  événements bruts (filtre forçant le repli), chemins masque de bits = chemins fenêtres sur les mêmes données, isolation RLS entre organisations.
- Les tests analytics existants (calculés à la main) et les 51 e2e passent.
- Comparaison ancien/nouveau code (`dist-base` contre `dist`) sur 40 000 événements aléatoires (alias anonymes, fuseau Europe/Paris avec changement d'heure, cohortes,
  filtres environnement/propriété/version, bornes en milieu de journée, périodes longues) : 379 appels, 0 différence (listes de parcours comparées sans troncature :
  à égalité de compte, l'ordre des ex æquo, auparavant arbitraire, est maintenant alphabétique).

## Reste à faire / risques

- **Web analytics** ≈ 2 à 2,5 s (limite) : ~10 balayages de `pageview_facts` (7 dimensions, masques, sessions, série, page d'entrée triée). Pistes : table de faits par
  session, ou ClickHouse si le volume dépasse largement la référence (porte G2/G5).
- Le cycle de vie parcourt tout l'historique pour la « première activité » : coût proportionnel à la rétention (395 j), pas seulement aux 30 jours demandés.
- Les analyses parallèles ouvrent jusqu'à 4 transactions (parcours, web) : dimensionner le pool de connexions (cf. ops).
- Les filtres sur propriété libre (ou breakdown) lisent les `props` du tas : ces requêtes ne profitent pas des index couvrants.
