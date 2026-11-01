import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'identifier-utilisateurs',
  category: 'install',
  title: 'Identifier les utilisateurs',
  summary: 'Reliez les événements anonymes à un compte avec identify, séparez deux utilisateurs avec reset et enrichissez la personne avec des propriétés.',
  sections: [
    {
      id: 'principe',
      title: 'Du visiteur anonyme au compte',
      body: `À la première visite, le SDK crée un identifiant anonyme (\`anon_…\`) et l'attache à tous les événements. Quand l'utilisateur se connecte, vous appelez \`identify\` avec l'identifiant de son compte. Les événements suivants portent cet identifiant, et le serveur rattache l'identifiant anonyme à ce compte : les événements d'avant la connexion comptent pour la même personne dans les entonnoirs, la rétention et les cohortes.

Utilisez l'identifiant interne de votre base (un UUID, un numéro) plutôt qu'une adresse e-mail. Il fait 200 caractères au plus.`,
    },
    {
      id: 'identify',
      title: 'Appeler identify',
      body: `Appelez \`identify\` juste après la connexion. Le second argument, facultatif, contient les propriétés de la personne.

${fence}ts
// Web
import { identify } from '@sheeptrack/web';
identify('user-42', { plan: 'pro' });
${fence}

${fence}kotlin
// Android
SheepTrack.identify("user-42", mapOf("plan" to "pro"))
${fence}

Avec le script HTML : \`window.SheepTrack?.identify('user-42', { plan: 'pro' })\`.

Chaque appel envoie un événement \`$identify\`. Le SDK mémorise l'identifiant : après un rechargement de page ou un redémarrage de l'application, vous n'avez pas besoin de rappeler \`identify\`. Rappelez-le pour changer l'identifiant ou mettre à jour les propriétés.

**Consentement requis.** Identifier une personne demande le consentement **Personnalisation**. Les événements identifiés envoyés sans lui sont refusés par le serveur.

- Sur le web, sans ce consentement, l'appel est mis en attente et appliqué dès que le visiteur l'accorde. Il est perdu si la page est rechargée avant.
- Sur Android, l'appel est ignoré.
- Si vous gérez le consentement hors de SheepTrack, appelez \`optIn(['analytics', 'personalization'])\` (web) une fois l'accord obtenu.`,
    },
    {
      id: 'alias',
      title: 'Pas de fonction alias',
      body: `Les SDK n'ont pas de fonction \`alias\`. La fusion entre l'identifiant anonyme et le compte se fait dans \`identify\` : l'événement \`$identify\` transporte l'ancien identifiant anonyme, et le serveur enregistre le lien.

Deux règles découlent de ce fonctionnement :

- Le premier lien d'un identifiant anonyme est conservé. Si un même navigateur identifie un second compte sans \`reset\`, l'identifiant anonyme reste rattaché au premier.
- Le même identifiant utilisé sur deux appareils désigne la même personne. Les identifiants anonymes des deux appareils lui sont rattachés.`,
    },
    {
      id: 'reset',
      title: 'Appeler reset à la déconnexion',
      body: `\`reset\` oublie l'utilisateur courant : le SDK génère un nouvel identifiant anonyme et ouvre une nouvelle session.

${fence}ts
import { reset } from '@sheeptrack/web';
reset();
${fence}

${fence}kotlin
SheepTrack.reset()
${fence}

Appelez-le à la déconnexion, surtout sur un appareil partagé : sinon le prochain visiteur serait compté comme le précédent. \`reset\` ne supprime aucune donnée déjà envoyée.`,
    },
    {
      id: 'proprietes-de-personne',
      title: 'Propriétés de personne',
      body: `Les propriétés passées à \`identify\` sont enregistrées sur la personne. À chaque nouvel appel, les clés reçues remplacent les anciennes valeurs et les autres clés sont conservées.

Elles servent à :

- définir des cohortes avec les règles **Propriétés de la personne** ([Cohortes](/cohorts)) ;
- cibler des [feature flags](/flags), par exemple \`plan\` égal à \`pro\`.

Gardez des valeurs simples (texte, nombre, booléen) et peu nombreuses. N'y mettez pas de données qui n'ont pas besoin d'être là, comme un nom, un e-mail ou une adresse : ces données personnelles se retrouvent dans votre base d'analytics et doivent être couvertes par votre politique de confidentialité.`,
    },
  ],
  related: ['concepts', 'evenements-personnalises', 'consentement', 'cohortes', 'rgpd-et-retention'],
};

export default guide;
