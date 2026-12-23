import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'installer-android',
  category: 'install',
  title: 'Installer le SDK Android',
  summary: 'Ajoutez le SDK Kotlin à une application Android, autorisez-la sur le projet et masquez les écrans sensibles.',
  sections: [
    {
      id: 'ajouter-le-sdk',
      title: 'Ajouter le SDK au projet',
      body: `Le SDK est en Kotlin, avec \`minSdk 24\` et sans dépendance tierce. Il est publié sur [JitPack](https://jitpack.io), un service gratuit qui construit la bibliothèque à partir du dépôt GitHub. Pas de compte à créer.

**1. Trouver la version.** Ouvrez la [liste des versions](https://github.com/SheepHost/sheeptrack/releases) et prenez la dernière dont le nom commence par \`android\`. Écrivez le nom complet de l'étiquette, préfixe compris, par exemple \`android-v0.1.0\`.

**2. Déclarer le dépôt JitPack**, dans \`settings.gradle.kts\` : ajoutez la dernière ligne au bloc qui existe déjà.

${fence}kotlin
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        maven("https://jitpack.io")
    }
}
${fence}

**3. Ajouter la dépendance**, dans \`app/build.gradle.kts\`, puis cliquez sur **Sync Now** dans Android Studio. La première construction d'une version par JitPack peut prendre quelques minutes.

${fence}kotlin
dependencies {
    implementation("com.github.SheepHost.sheeptrack:sheeptrack:android-v0.1.0")
}
${fence}

Le manifeste du SDK ajoute les permissions \`INTERNET\` et \`ACCESS_NETWORK_STATE\`. Pour Jetpack Compose, ajoutez aussi \`com.github.SheepHost.sheeptrack:sheeptrack-compose\` avec la même version.

**4. Voir le premier événement.** Faites les étapes « Initialiser » et « Autoriser l'application » ci-dessous, puis ajoutez ces lignes dans le \`onCreate\` de votre premier écran : la feuille de consentement s'ouvre au premier lancement.

${fence}kotlin
if (!SheepTrack.consent.isValid) SheepTrack.consent.show(this)
${fence}

Avec la bannière par défaut, **rien n'est envoyé tant que la personne n'a pas accepté** : touchez **Tout accepter**, changez d'écran, puis regardez [Événements en direct](/events/live). Au tout premier lancement, la feuille peut s'afficher en anglais, le temps que les textes du projet arrivent.`,
    },
    {
      id: 'initialiser',
      title: 'Initialiser dans Application',
      body: `Appelez \`init\` une fois, dans \`Application.onCreate\`. Déclarez cette classe dans \`android:name\` de la balise \`<application>\` du manifeste.

${fence}kotlin
class App : Application() {
    override fun onCreate() {
        super.onCreate()
        SheepTrack.init(this, "pk_xxx", Options(host = "https://VOTRE-HOTE"))
    }
}
${fence}

Le même appel, avec votre clé et votre hôte, est avec le choix **Android** de [Paramètres > Installation](/settings/install).

L'hôte doit être en HTTPS. Le HTTP n'est accepté que dans un build débogable ; en release, le SDK reste inactif et écrit une erreur dans Logcat.

Options de \`Options\` : \`environment\` (par défaut \`dev\` pour un build débogable, sinon \`prod\`), \`flushAt\` (20 événements), \`flushIntervalMs\` (10 s), \`sessionTimeoutMs\` (30 min), \`maxQueueBytes\` (50 Mo), \`autoScreens\`, \`captureCrashes\` et \`replay\` (un \`ReplayOptions\`).`,
    },
    {
      id: 'autoriser-l-application',
      title: 'Autoriser l\'application sur le projet',
      body: `Une application mobile n'envoie pas d'origine web. Chaque requête porte l'en-tête \`X-App-Id\`, qui contient le nom de package de l'application.

Dans [Paramètres > Projet](/settings/project), ajoutez ce nom de package dans **Identifiants d'application mobile** (un par ligne). Sans cela, le serveur répond 403.

Lancez l'application, puis vérifiez l'arrivée des événements dans [Événements en direct](/events/live).`,
    },
    {
      id: 'ce-qui-est-collecte',
      title: 'Ce que le SDK collecte',
      body: `- **Écrans** : un événement \`$screen\` (propriété \`name\`) à chaque reprise d'une Activity, avec le nom simple de sa classe. Désactivez-le avec \`autoScreens = false\` et appelez \`SheepTrack.screen("Checkout")\` vous-même.
- **Sessions** : une nouvelle session démarre après 30 minutes d'inactivité, et l'ancienne reçoit un événement \`$session_end\`.
- **Plantages** : un plantage non géré est enregistré comme \`$error\` et envoyé au lancement suivant. \`SheepTrack.captureException(t)\` envoie une erreur gérée.
- **Contexte** : plateforme, version et modèle de l'appareil, version et build de l'application, réseau, langue, orientation, taille d'écran, et l'écran affiché (\`screen\`) dès qu'un écran a été montré.
- **Événements perso** : \`SheepTrack.track("purchase", mapOf("amount" to 12))\`.

Les événements sont groupés, compressés et gardés sur disque (50 Mo au plus) quand le réseau manque. L'envoi se fait toutes les 10 secondes ou toutes les 20 événements, à la mise en arrière-plan et au retour du réseau.

Pour lire les piles d'une version minifiée, envoyez son fichier \`mapping.txt\` (R8 ou ProGuard) avec la même version que les erreurs (\`versionName+versionCode\`, par exemple \`1.0+1\`) et une clé privée au périmètre \`sourcemaps\` (voir le guide [Erreurs et source maps](/help/erreurs-et-sourcemaps)) :

\`\`\`
npx @sheeptrack/cli sourcemaps upload --release 1.0+1 --file app/build/outputs/mapping/release/mapping.txt
\`\`\``,
    },
    {
      id: 'consentement-et-masquage',
      title: 'Consentement, replay et masquage',
      body: `Le SDK ne collecte rien tant qu'il n'a pas téléchargé la configuration du projet, et n'écrit sur le disque (identifiant, session, file d'événements) qu'avec le choix **Mesure d'audience**. Le replay demande **Relecture de sessions**, et \`identify\` demande **Personnalisation**.

- \`SheepTrack.consent.show(activity)\` ouvre la feuille de consentement native. \`SheepTrack.consent.isValid\` indique si un choix valide existe déjà.
- \`consent.acceptAll()\`, \`consent.rejectAll()\` et \`consent.set(mapOf("analytics" to true))\` enregistrent un choix sans afficher la feuille. Les catégories non listées sont refusées.
- Avec la mesure exemptée, tant que la personne n'a pas accepté la mesure d'audience, le SDK n'envoie que les écrans vus (\`$screen\`) : pas d'événement personnalisé, d'erreur, de replay ni d'appel de flag (les flags rendent leur valeur par défaut). \`consent.optOut()\` arrête aussi cette mesure ; la feuille propose le même choix par un petit lien.

Le replay capture des images de l'écran (2 images par seconde pendant l'interaction, taille réduite de moitié). Avant envoi, le SDK noircit :

- tous les \`EditText\`, les champs de mot de passe (y compris un \`TextView\` de type mot de passe) et les \`WebView\` ;
- les vues passées à \`SheepTrack.mask(view)\` ;
- les écrans entiers désignés par \`SheepTrack.noCapture(activity)\`.

Les autres textes et images sont enregistrés tels qu'ils s'affichent. Les fenêtres avec \`FLAG_SECURE\` et les boîtes de dialogue ne sont pas capturées. En Compose, ajoutez \`Modifier.sheepMask()\` à chaque champ sensible : les champs Compose ne sont pas détectés automatiquement. \`SheepTrack.replay.pause()\` et \`resume()\` suspendent l'enregistrement sur un écran sensible. \`ReplayOptions(wifiOnly = true)\` retient l'envoi jusqu'à un réseau non facturé au volume.

Chaque option, méthode, événement et limite est listé dans la [référence du SDK Android](https://github.com/SheepHost/sheeptrack/blob/main/docs/sdk-android.md) (en anglais).`,
    },
  ],
  related: ['prise-en-main', 'installer-sdk-web', 'identifier-utilisateurs', 'evenements-personnalises', 'erreurs-et-sourcemaps'],
};

export default guide;
