# ee/ : édition entreprise

Ce dossier contient les modules payants de SheepTrack. Ils sont sous licence commerciale (`ee/LICENSE`, projet à faire relire par un avocat), pas sous AGPL.

## Règle

Le code hors de `ee/` ne doit pas importer de code de `ee/`. Il peut seulement le charger s'il est présent, pour qu'une instance AGPL fonctionne sans lui.
Dans l'autre sens, `ee/` peut utiliser le cœur : il le fait par le nom de paquet `@sheeptrack/server/<chemin>.js` (le `dist` du serveur), jamais par un chemin relatif. Ainsi `ee/` et le serveur partagent les mêmes classes (injection Nest, contexte de requête).

## Contenu

| Dossier | Rôle |
|---|---|
| `server/` | Paquet `@sheeptrack/ee-server` : modules Nest chargés au démarrage. Aujourd'hui : `ai_replay` (résumés IA des sessions, `server/src/replay-ai`). |
| `tools/` | Outils de l'éditeur : émission des clés de licence. Jamais installés chez un client. |

## Comment le serveur trouve `ee/`

`apps/server/src/modules/ee-loader.ts` fait un `import()` dont le chemin est calculé au démarrage. Dans l'ordre :

1. `SHEEPTRACK_EE=off` : rien n'est chargé (instance communautaire, même si `ee/` est là).
2. `SHEEPTRACK_EE_DIR` : chemin explicite (dossier avec `dist/index.js`, ou fichier). Un chemin faux arrête le démarrage.
3. `<dépôt>/ee/server/dist/index.js`, puis le paquet `@sheeptrack/ee-server` installé à côté du serveur (image Docker).

Rien trouvé : une ligne d'info, le serveur démarre avec le cœur seul. Trouvé mais cassé (dépendance absente, mauvaise version d'API) : une erreur bien visible dans les journaux, et le serveur démarre quand même sans les modules.

`ee/server/src/index.ts` exporte `edition` : la liste des modules Nest à ajouter, avec `apiVersion: 1`.

## Ajouter un module

1. Créer le dossier dans `ee/server/src/<module>/` avec son module Nest ; y poser les routes sous `@RequireModule('<clé>')` (`@sheeptrack/server/modules/require-module.js`).
2. L'ajouter à `edition.modules` et `edition.provides` dans `ee/server/src/index.ts`.
3. Si le cœur doit en dépendre (un outil MCP, par exemple), définir un jeton d'injection optionnel dans `apps/server/src/modules/` et le fournir depuis `ee/` (voir `SESSION_SUMMARIZER` pour `ai_replay`). Le cœur teste sa présence ; il n'importe rien.
4. Les clés de module valides sont dans `apps/server/src/modules/keys.ts` (et `MODULE_KEYS` de `ee/tools/license-lib.mjs`, un test vérifie qu'elles sont identiques).

## Modules

| Clé | État |
|---|---|
| `ai_replay` | Dans `ee/server`. Routes `ai-summary` et clé IA d'organisation (écriture) derrière la garde. |
| `sso` | Code dans le cœur (`apps/server/src/orgs/sso.controller.ts`), garde posée sur la configuration. La connexion SSO elle-même n'est jamais bloquée. |
| `extended_replay`, `s3_export`, `audit_log_advanced` | Clé réservée, pas encore de fonction : voir `docs/TODO.md`. |

## Qui décide qu'un module est disponible

`ModuleGate` (`apps/server/src/modules/gate.ts`) : une clé de licence valide qui liste le module l'accorde à toute l'instance ; sinon, sur l'offre hébergée (mode `multi` avec Stripe), l'abonnement de l'organisation décide (le cœur le lit par `EntitlementsService`, `ee/` n'a rien à brancher) ; sinon c'est refusé. Un module non disponible répond 402 `{ error: "module_required", module }`. Détail : `docs/ops.md` « Modules ». Dans les tests e2e d'`ee/`, `grantModules(h)` (`@sheeptrack/server/e2e/harness.js`) simule un abonné.

## Licences (clés)

Une instance auto-hébergée active ses modules avec `SHEEPTRACK_LICENSE_KEY`. Format, vérification et délai de grâce : `apps/server/src/modules/license.ts` et `docs/install.md`.

Émettre une clé (clé de signature privée gardée par l'éditeur, hors du dépôt) :

```bash
node ee/tools/issue-license.mjs --key ~/.config/sheeptrack/license-signing-key.pem \
  --licensee "Acme SAS" --instance analytics.acme.com --modules sso,ai_replay --days 365
```

`--test` signe avec une paire jetable et affiche sa clé publique (essais seulement). `--gen-key <fichier>` crée une nouvelle paire de signature. Tests : `pnpm --filter @sheeptrack/ee-tools test`.

Remplacer la clé de signature : `--gen-key`, puis coller la clé publique dans `LICENSE_PUBLIC_KEY` (`apps/server/src/modules/license.ts`). Les clés déjà émises cessent alors d'être valides.

Candidat repéré, resté dans le cœur : le Claude Agent SDK (conditions commerciales d'Anthropic) n'est plus une dépendance du serveur AGPL, seulement de `ee/server`.
