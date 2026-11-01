# Logo SheepTrack

<img src="logo.svg" alt="SheepTrack" width="280" height="64">

## Idée

La marque est une piste : deux empreintes de sabot fendu qui se suivent en diagonale, la trace qu'un mouton laisse au sol, au sens propre « sheep track ».
Chaque empreinte a deux onglons étroits et pointus vers l'avant ; c'est la répétition en pas qui dit « empreinte » au premier regard, là où une empreinte seule et symétrique se lisait comme des poumons ou une feuille.
Un passage suivi pas à pas, ce que fait le produit avec une session. Pas de mouton dessiné, pas de courbe, pas de motif folklorique.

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

- un bord intérieur droit, vertical, de 24 unités ;
- un talon : demi-cercle de rayon 5 (la moitié de la largeur w = 10) ;
- un bord extérieur : arc de rayon R = (w² + h²) / 2w = 33,8, tangent au talon et qui rejoint la pointe (h = 24, de la pointe au centre du talon).

Une empreinte = deux onglons séparés de 4 unités (bords intérieurs parallèles), l'onglon gauche reculé de 2 unités.
Les deux empreintes sont identiques :

| | Empreinte arrière | Empreinte avant |
| --- | --- | --- |
| Axe (milieu de l'écart) | x = 19 | x = 45 |
| Bords extérieurs | x = 7 et 31 | x = 33 et 57 |
| Pointes (gauche / droite) | y = 30 / 28 | y = 7 / 5 |
| Bas des talons | y = 59 / 57 | y = 36 / 34 |

Un pas = +26 en x, −23 en y. La boîte optique (7 → 57, 5 → 59) est centrée sur 32, 32. Quatre chemins, quatre segments chacun.
`build.py` (même dossier) régénère tous les fichiers à partir de ces chemins : `python3 docs/brand/build.py`
(il faut fontTools + brotli, `rsvg-convert` et `pnpm install` pour la police Inter).

## Wordmark

« SheepTrack » en Inter (la police du produit) graisse 600, approche −0,01 em, d'un seul mot.
Dans l'application il reste du texte vivant (net à toutes les tailles, lu par les lecteurs d'écran) ;
dans les fichiers SVG il est vectorisé depuis Inter Variable pour s'afficher sans la police.
Hauteur de capitale = 26 unités (la moitié de la hauteur de la marque), centrée sur l'axe de la marque ; espace marque → texte : 14 unités.

## Zone de protection et tailles minimales

- Zone libre autour du logo : au moins la largeur d'une empreinte (24 unités).
- Marque seule : 16 px minimum (favicon) ; à 16 px l'écart entre onglons fait 1 px, les deux empreintes restent lisibles comme deux pas.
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

Au lancement (`shell/launch-screen.ts`), l'empreinte arrière puis l'empreinte avant se posent (fondu + léger déplacement vertical), dans `--dur-signature` (900 ms).
En mouvement réduit, il ne reste qu'un fondu de 120 ms, sans déplacement.

## Accessibilité

- `<st-logo>` est décoratif (`aria-hidden`) : il est toujours accompagné du texte « SheepTrack ».
- Les fichiers SVG portent `role="img"` et un `<title>` ; en HTML, donner `alt="SheepTrack"`.

## À ne pas faire

- Pas de dégradé, d'ombre, de contour, de reflet ni d'effet 3D ou verre.
- Ne pas déformer, incliner ni retourner la marque, ne pas garder une seule empreinte (seule et symétrique, elle se lit comme un organe ou une feuille), ne pas en ajouter une troisième.
- Ne pas changer la graisse, la police ou la casse du wordmark, ni séparer « Sheep » et « Track ».
- Ne pas poser la marque couleur sur un fond qui ne contraste pas : utiliser la version monochrome.
- Ne pas ajouter de mouton, de lauburu, d'étincelle ou de graphique autour de la marque.
