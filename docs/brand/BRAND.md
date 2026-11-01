# Logo SheepTrack

<img src="logo.svg" alt="SheepTrack" width="281" height="64">

## Idée

La marque est une empreinte de sabot fendu : la trace qu'un mouton laisse au sol, au sens propre « sheep track ».
Deux onglons, l'un posé un peu en avant de l'autre, comme pris en plein pas : un passage enregistré, ce que fait le produit avec une session.
Pas de mouton dessiné, pas de courbe, pas de motif folklorique : une forme d'éleveur et de randonneur, lisible d'un coup d'œil.

## Fichiers

| Fichier | Usage |
| --- | --- |
| `logo-mark.svg` | Marque seule, couleur, s'adapte au thème clair ou sombre (`prefers-color-scheme`). |
| `logo.svg` | Marque + wordmark horizontal, couleur, adaptatif. En-tête du README. |
| `logo-mono.svg` | Marque + wordmark en `currentColor` : une seule couleur, pour l'impression, les tampons, le fond photo. |
| `apps/dashboard/public/favicon.svg` | Favicon (marque seule, adaptative). |
| `apps/dashboard/public/favicon-32.png`, `apple-touch-icon.png` | Repli PNG : marque blanche sur tuile Vert Sommet. |
| `apps/dashboard/src/app/ui/logo.ts` | Composant `<st-logo>` : même géométrie, couleur `--primary-text`. |

## Grille

Carré de 64 × 64 unités. Chaque onglon se construit avec trois éléments :

- un bord intérieur droit, vertical ;
- un talon : demi-cercle de rayon 11 (la moitié de la largeur w = 22) ;
- un bord extérieur : arc de rayon R = (w² + h²) / 2w = 35,75, tangent au talon et qui rejoint la pointe (h = 33, de la pointe au centre du talon).

| | Onglon gauche | Onglon droit |
| --- | --- | --- |
| Bord intérieur | x = 29 | x = 35 |
| Bord extérieur | x = 7 | x = 57 |
| Pointe | y = 12 | y = 8 |
| Centre du talon | y = 45 | y = 41 |

L'écart entre les onglons vaut 6 unités et reste constant (bords parallèles). Le décalage de 4 unités est le « pas ».
La boîte optique (7 → 57, 8 → 56) est centrée sur 32, 32. Deux chemins, quatre segments chacun.

## Wordmark

« SheepTrack » en Inter (la police du produit) graisse 600, approche −0,01 em, d'un seul mot.
Dans l'application il reste du texte vivant (net à toutes les tailles, lu par les lecteurs d'écran) ;
dans les fichiers SVG il est vectorisé depuis Inter Variable pour s'afficher sans la police.
Hauteur de capitale = 26 unités (0,54 × la hauteur de la marque), centrée sur l'axe de la marque ; espace marque → texte : 15 unités.

## Zone de protection et tailles minimales

- Zone libre autour du logo : au moins la largeur d'un onglon (22 unités, un tiers de la hauteur de la marque).
- Marque seule : 16 px minimum (favicon). En dessous de 24 px, ne pas l'accompagner d'un texte plus petit que 13 px.
- Logo horizontal : 96 px de large minimum.

## Couleurs

| Rôle | Clair | Sombre |
| --- | --- | --- |
| Marque | Vert Sommet `#004d40` | `#47d1a8` (`--primary-text` sombre) |
| Wordmark | Ardoise `#2a363d` (`--text`) | Brume `#ebeff1` (`--text` sombre) |
| Monochrome | `currentColor` | `currentColor` |

Le Rouge Piment `#fc4f47` reste un accent d'interface ; il n'entre pas dans le logo.
Dans le dashboard, la marque prend `var(--primary-text)` et suit donc le thème choisi.

## Animation

Au lancement (`shell/launch-screen.ts`), les deux onglons se posent l'un après l'autre (fondu + léger déplacement vertical), dans `--dur-signature` (900 ms).
En mouvement réduit, il ne reste qu'un fondu de 120 ms, sans déplacement.

## Accessibilité

- `<st-logo>` est décoratif (`aria-hidden`) : il est toujours accompagné du texte « SheepTrack ».
- Les fichiers SVG portent `role="img"` et un `<title>` ; en HTML, donner `alt="SheepTrack"`.

## À ne pas faire

- Pas de dégradé, d'ombre, de contour, de reflet ni d'effet 3D ou verre.
- Ne pas déformer, incliner, ni redessiner les onglons symétriques (le décalage est voulu).
- Ne pas changer la graisse, la police ou la casse du wordmark, ni séparer « Sheep » et « Track ».
- Ne pas poser la marque couleur sur un fond qui ne contraste pas : utiliser la version monochrome.
- Ne pas ajouter de mouton, de lauburu, d'étincelle ou de graphique autour de la marque.
