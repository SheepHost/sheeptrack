# Suite

## État (2026-11-01)
Phases A à C terminées et fusionnées dans main (serveur, SDK, dashboard, infra). Build, 49 tests serveur, 57 e2e serveur et 139 tests dashboard verts.

## Fait récemment
- Résumés IA des sessions (branche `feat/replay-ai-summaries`) : module `replay-ai` qui construit une chronologie compacte et anonymisée de la session (pages, clics avec sélecteur, champs touchés sans leur valeur, erreurs, requêtes en échec, clics de rage, morts ou en erreur, `console.warn`/`error`, inactivités, durée) et l'envoie au Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) sans aucun outil (`tools: []`, `allowedTools: []`, toute demande d'outil refusée sauf la sortie structurée), un seul tour, aucun réglage ni MCP lu sur le disque, environnement du sous-processus réduit à la clé. Sortie JSON validée : résumé, intention, issue, points de friction, étapes de reproduction, segments `{startMs, endMs, tone, label}`. Stocké dans `replay_ai_summaries` (RLS, supprimé avec la session), régénérable, limité par projet (`REPLAY_AI_RATE_PER_HOUR`), `GET`/`POST /api/v1/projects/:id/sessions/:sid/ai-summary`, état `not_configured` quand ni l'organisation (sa propre clé) ni l'instance (`ANTHROPIC_API_KEY` ou `CLAUDE_CODE_OAUTH_TOKEN`, repli) n'a d'identifiant. Dashboard : bloc « Résumé IA » de la page session, segments verts/rouges dans la barre du player (message `segments`). MCP : outil `summarize_session`, désactivé par défaut. Erreurs : lien « Voir le replay » au moment de l'erreur et sessions touchées dans le détail.
  - **Règle données personnelles (IA)** : rien de ce qui part vers le modèle ou revient par MCP ne doit identifier une personne. Ni `distinct_id`, ni e-mail, ni valeur saisie, ni propriétés des événements personnalisés (leur nom seulement), ni paramètre de requête ou fragment d'URL, segments d'URL ressemblant à un identifiant remplacés par `:id`, e-mails, numéros, jetons, UUID et IP des messages remplacés par des marqueurs (`apps/server/src/replay-ai/timeline.ts`, testé). Toute nouvelle source envoyée au modèle passe par ces fonctions de nettoyage.
- Bannière de consentement : reprend sans réglage la police, les couleurs et le premier bouton du site, variables CSS `--pt-*` pour la charte exacte ; bouton flottant « Gérer mes cookies » après un choix (retrait à tout moment), remplacé par tout élément `data-pt-consent-open` du site. Documenté dans llms.txt, le guide Consentement et un nouveau prompt d'agent « Adapter la bannière et permettre le retrait ».
- UX du dashboard : barre latérale en groupes titrés (Analyser, Comportement, Produit) avec Tendances (`/trends`) en entrée propre ; Paramètres réduits à Projet (+ Conservation des données), Installation, Clés, Consentement, Agents IA ; rôle par projet dans Organisation > Membres, Mon compte dans le menu utilisateur (anciennes URL redirigées) ; filtres période/env/version seulement sur les vues d'analyse. États vides qui distinguent « jamais reçu » de « rien pour ces filtres », premier événement affiché à l'installation, brouillons d'entonnoir et de tendance restaurés, entonnoirs « Page vue » + URL et liens en un clic, tableau de bord « Démarrage » créé avec chaque projet.
- Chaîne d'approvisionnement : `pnpm audit --prod` à zéro (overrides body-parser, multer, js-yaml, fast-uri dans `pnpm-workspace.yaml`), images node et rustfs épinglées par digest, ports des stacks locale et dev liés à `127.0.0.1`, le serveur refuse en https un `JWT_SECRET`/`ENCRYPTION_KEY` de moins de 32 caractères ou contenant `change-me`, `SMTP_URL` documenté comme obligatoire en `multi`.
- Serveur MCP hébergé (`POST /mcp`, Streamable HTTP sans état, `@modelcontextprotocol/sdk`) : authentifié par une clé privée du projet (`Authorization: Bearer sk_…`, même garde et même isolation RLS que l'API), désactivé par défaut, outils autorisés par projet (Paramètres > Agents IA (MCP), migration `mcp_settings`). Lecture : aperçu, événements, tendances, entonnoir, rétention, parcours, erreurs, flags, expériences, diagnostic d'installation. Écriture (`toggle_flag`, `set_flag_rollout`) derrière l'interrupteur « Autoriser les écritures » et la portée `write`, journalisée dans l'audit au nom de la clé ; les flags de production restent réservés aux admins. Chiffres agrégés seulement (ni identifiants, ni e-mails, ni règles de ciblage, ni replays). Débit limité par clé. Création d'une clé dédiée et configurations Claude Code, Cursor et Claude Desktop prêtes à copier ; guide « Connecter un assistant IA (MCP) ».
- Premier usage guidé : écran **Bienvenue** quand l'organisation n'a pas de projet (nom + adresse du site, normalisée en origine), page Installation en trois étapes numérotées (autoriser le site avec ajout en ligne, installer par snippet ou agent IA, vérifier) avec « Rien n'arrive ? » et « Et maintenant ? ». La redirection après création de projet était annulée par la sélection automatique du projet (corrigé, test Playwright).
- États vides reliés au guide de leur vue (slugs vérifiés à la compilation). Guides : prise en main réécrite, nouveau guide « Installer avec un agent IA », abonnement (Usage et plan), rôles et boutons masqués ; affirmation fausse corrigée (« liste d'origines vide = tout accepté »).
- Permissions : `GET /projects` renvoie le rôle effectif par projet (surcharge de projet comprise) ; le dashboard masque les actions que le rôle ne permet pas (création, modification, suppression, partage, consentement réservé aux admins). Balayage e2e de toutes les routes d'écriture (67) contre une organisation étrangère et un viewer.
- Passe visuelle (22 vues × clair/sombre × 1280/375 px, captures Playwright) : grille `.page`, cartes et piles contraintes (plus de contenu rogné sur mobile, test Playwright ajouté), ligne vide du bandeau support sur les pages courtes, tableaux (ombres de défilement, colonne de libellé qui se replie, cellules resserrées sur téléphone), chevron des `<details>`, interrupteurs et barres d'actions sur mobile, titres des tableaux de Parcours, libellés du Sankey, sélection/curseur/barres de défilement/cases thématisés, erreur NG0203 (Parcours, Heatmaps), libellés anglais restants en français.
- `apps/server/scripts/seed-demo.mjs` : jeu de démo réaliste par l'ingestion publique (sessions, entonnoir, erreurs, frustration, visiteurs récurrents).
- SDK web : sans option `environment` (ni `data-env`), l'environnement est celui par défaut du projet (le serveur l'applique déjà).
- Facturation en libre-service (FR-ORG-14, branche `saas-iteration`) : Stripe Checkout, portail client, webhook signé qui relit l'abonnement, plan gratuit `DEFAULT_PLAN` à l'inscription et à la fin d'un abonnement, carte « Abonnement » dans Organisation > Plan. Procédure dans docs/ops.md.
- Installation par agent IA : `/llms.txt` (guide pour agents, hôte rempli), `GET /i/v1/doctor?key=&origin=` (contrôles clé, origine, consentement, premier événement, avec la correction), bouton « Copier le prompt pour votre agent » dans Paramètres > Installation.
- Aide « Origines autorisées » corrigée : une liste vide refuse tous les navigateurs (le texte disait de la laisser vide en développement).
- Chronologie du replay : `$errorclick` affiché (type « Clic en erreur », compté dans le filtre « frustration »).
- Connexion refusée par SSO imposé (403 `ssoRequired`) : message dédié au lieu de « Les inscriptions sont fermées ».
- `docs/install.md` §5 décrit la sauvegarde automatique vers S3 (04:15, 14 jours).
- Écarts dashboard ↔ serveur comblés : désactivation TOTP, renvoi d'invitation, lien d'invitation `/invitation/:token`, `/usage` avec série `daily`, liaison OIDC, redirection après inscription (étape « vérifiez votre boîte mail »).
- FR-RPW-14 : événement `$errorclick`, marqueur dans le player, filtre `errorClick` sur les sessions, colonne dans les heatmaps de frustration (requête repliée dans `analytics/sql/events.ts`).
- Réconciliation S3 et export d'organisation en streaming (mémoire bornée).
- Perf analytics (NFR-05) : index couvrants, table `pageview_facts`, requêtes réécrites ; voir docs/perf.md.
- Bundle initial du dashboard sous le budget (dictionnaires i18n chargés à la demande).
- Aide intégrée : 25 guides fr/en, recherche, palette de commandes, raccourci `?`, lien « ? » par vue.
- Passe design : cartes et tableaux sans double cadre, KPI, graphique, états vides, boutons icône, formulaires. Bug des KPI négatifs corrigé.

## En cours
- Logo : redessiné en piste de deux empreintes à onglons effilés (charte et script dans `docs/brand/`) pour ne plus évoquer des poumons ; reste à le tester auprès de personnes (lecture à première vue, favicon 16 px).

## À faire

### Revue et vérification
- Phase D : revue de code (`/code-review`), puis apple-design sur le dashboard, corrections.
- Passe visuelle, reste : états remplis de Flags, Expériences, Cohortes, Tableaux de bord et Heatmaps (le jeu de démo ne crée que des événements), player de replay, palette de commandes, feuilles modales ; `select` natif du rôle dans Organisation à remplacer par `st-select`.
- Confirmer dans un vrai Chrome le délai d'affichage des pages (2 à 5 s observés dans le panneau intégré, probablement dû à la limitation de `requestAnimationFrame` ; à écarter).
- Largeur étroite (~390 px) : corrigé ; le shell est contraint, le débordement horizontal est supprimé et le tiroir de navigation reste dans la fenêtre. Couvert par un test Playwright.
- Barre d'outils en largeur ~800 px : corrigé ; les sélecteurs de période et d'environnement ne se recouvrent plus. Couvert par un test Playwright.
- Mesures de perf à confirmer sur le matériel cible.

### Produit
- Agent IA, suite : commande `npx @sheeptrack/setup` (détection, diff, `--dry-run`, sortie machine), messages d'erreur du SDK avec la correction (clé absente, origine refusée).
- Facturation, suite : tester avec un vrai compte Stripe (mode test) et le CLI `stripe listen` ; page de tarifs publique ; dépassements facturés à l'usage (aujourd'hui les quotas bloquent) ; TVA (Stripe Tax) ; e-mails d'échec de paiement (Stripe les envoie si activés). Les organisations existantes sans plan gardent les limites par défaut.
- Documentation du SDK : l'existant couvre l'installation (README de `packages/sdk-web` et de `sdks/android`, guides d'aide `installer-sdk-web`, `installer-android`, `identifier-utilisateurs`, `evenements-personnalises`, `consentement`) mais pas de référence complète. À faire : référence d'API exhaustive pour le web et Android (toutes les options d'`init` avec valeurs par défaut, chaque méthode avec signature et exemple, attributs `data-pt-*`, catégories de consentement et leur effet), liste des événements et propriétés réservés (`$pageview`, `$autocapture`, `$rageclick`, `$deadclick`, `$errorclick`, `$error`, `$identify`, `$scroll_depth`…), plafonds et limites (taille de file, longueurs, quotas), comportement hors ligne et à la fermeture de page, format du protocole d'ingestion `/i/v1` (lots, compression, ids, erreurs) pour écrire un SDK tiers ou un envoi serveur, recettes par framework (Angular, React, Astro, Next, Vue, SSR), guide de migration depuis un autre outil, dépannage (rien n'arrive : clé, origine autorisée, consentement non publié, bloqueurs de publicité), et contrôle que les exemples compilent et que la doc reste synchronisée avec `index.ts`. Le SDK iOS n'existe pas encore : à décider.
- API SheepTrack publique : l'API d'administration `/api/v1` existe et accepte les clés privées, mais elle n'est ni documentée ni garantie stable. À faire : spécification OpenAPI générée depuis les DTO, versionnage et politique de compatibilité, portées (lecture seule, écriture, par ressource) sur les clés privées, limites de débit et pagination homogènes, guide d'aide dédié, exemples curl et client TypeScript.
- Perf : web analytics encore à 2 à 2,5 s (p95 jusqu'à 3,6 s sous charge). Pistes : table de faits par session, ou ClickHouse (porte G2).
- Accents de couleur par vue (Cohortes, Tableaux de bord, Parcours, Heatmaps, Rétention) : trancher pour n'en garder qu'un.
- Écrans manquants : export et effacement RGPD par personne, rotation de la clé publique, configuration SSO d'organisation (domaines DNS), liste et révocation des liens de partage (le texte `sessions.shareHint` promet des « réglages du projet »).
- `aria-label` long pour le champ « Version » de la barre d'outils (touche `shell.ts`).
- TOTP : la désactivation n'invalide pas les autres sessions (JWT sans état) ; pas de codes de secours.
- `daily.flag_evaluations` vaut toujours 0 (compteur mensuel seulement) ; `daily` est recalculé à chaque requête.
- Option : proxy d'assets pour le player (img-src/font-src externes).

### Outillage de test et de développement (par ordre d'utilité)
- Tests navigateur Playwright dans le dépôt : inscription (avec et sans vérification d'e-mail), connexion avec TOTP, déconnexion puis reconnexion, invitation (nouveau compte et compte existant), rendu de l'Aperçu (KPI), aide. Captures de référence en clair et en sombre pour détecter les régressions visuelles. Les bugs d'inscription et de KPI négatifs n'ont été trouvés qu'à la main.
- Mesures dans un vrai Chrome (extension Claude in Chrome connectée) : le panneau intégré ralentit `requestAnimationFrame`, les animations y semblent figées et le délai d'affichage de 2 à 5 s est invérifiable.
- Mailpit (récupérateur d'e-mails) dans `deploy/docker-compose.dev.yml` avec `SMTP_URL` de dev : aujourd'hui aucun e-mail ne part et le lien de vérification se lit dans les logs du serveur. Permet de tester inscription, invitation et renvoi comme un utilisateur.
- Fournisseur OIDC de test (Keycloak ou équivalent) dans le compose de dev, pour vérifier liaison OIDC, TOTP après OIDC et SSO d'organisation autrement que par des mocks.
- Script de seed : `seed-demo.mjs` couvre les événements ; reste flags, expériences, cohortes, tableaux de bord, replays et comptes de test connus.
- Accessibilité automatisée (axe) dans les tests Playwright : le dashboard vise le WCAG sans contrôle continu.
- CI et revue : autoriser le connecteur GitHub, configurer le remote et la CI (build, tests, e2e, taille du SDK, licences) ; renseigner la clé de projet SonarQube (`.sonarlint/connectedMode.json` ou `sonar-project.properties`) pour l'analyse de qualité et de sécurité.
- Agents : règle de permission pour `git worktree remove` / `git branch -d` (refusé par le classifieur pendant le nettoyage) ; fusions de branches de worktrees à automatiser ; les worktrees d'agents peuvent disparaître lors d'une coupure d'usage (les agents ont dû recréer leurs branches) et `pnpm --filter` refuse de tourner dans un worktree dont `node_modules` est un lien symbolique.

### Serveur et exploitation
- SDK Android : `release = 1.0(1)` est refusé par le téléversement de sourcemaps (`safeRelease`) ; la désobfuscation Android ne peut pas marcher telle quelle (le curl du README Android échouerait aussi).
- Export RGPD par personne (`gdpr.service.ts`) encore en mémoire ; `retention.service` et `purge.service` chargent tous les projets.
- Export d'organisation : transaction ouverte pendant l'upload (délai 600 s) ; un export de plus de 10 minutes échoue.
- Migrations `analytics_perf` et `replay_chunks_s3_key_idx` : verrou d'écriture pendant la création des index ; sur une grosse base, créer les index avec `CONCURRENTLY` avant (procédure dans docs/ops.md, non testée).
- Les triggers de `pageview_facts` sont sur le chemin d'ingestion (surcoût mesuré ≈ 1,2 ms par lot de 100) : à surveiller. Parcours et web analytics ouvrent jusqu'à 4 connexions par appel : surveiller le pool.
- Les analyses sont en POST : le test de fuite (GET seulement) ne les couvre pas, l'isolation est vérifiée dans analytics.e2e.
- Parcours OIDC (liaison, succès du TOTP après OIDC) non vérifiés avec un vrai fournisseur.

### Documentation
- Guides d'aide rédigés à partir du code, pas testés en conditions réelles : relecture par quelqu'un qui installe l'outil pour la première fois. `npm install @sheeptrack/web` : vérifier que le paquet est publié. Plafonds cités (20 `$error`, 100 `$console`, …) relus dans le code, jamais mesurés.
- Modèles RGPD (docs/privacy) à faire valider juridiquement.

### Nettoyage local
- Worktrees et branches `worktree-agent-*` restants (dont `agent-a0cbf…`), conteneurs docker `sheeptrack-dev-*` et `sheeptrack-perf-pg-*`, serveur de test sur le port 3000.
- Comptes de test en base de dev : `bug2@example.com`, `design@dev.test`, `demo@sheeptrack.local` (identifiants dans `.dev-login.txt`, non versionné) ; projet « Boutique démo » et ses 739 événements.
