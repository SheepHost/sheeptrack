import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'evenements-personnalises',
  category: 'install',
  title: 'Événements personnalisés',
  summary: 'Envoyez vos propres événements avec track, nommez-les de façon stable et connaissez les événements réservés du SDK.',
  sections: [
    {
      id: 'envoyer',
      title: 'Envoyer un événement',
      body: `Appelez \`track\` avec le nom de l'événement et, si besoin, un objet de propriétés.

${fence}ts
// Web
import { track } from '@sheeptrack/web';
track('plan_selected', { plan: 'pro', seats: 5 });
${fence}

${fence}kotlin
// Android
SheepTrack.track("purchase", mapOf("amount" to 12, "currency" to "EUR"))
${fence}

Avec le script HTML : \`window.SheepTrack?.track('signup_clicked')\`.

Pour suivre un clic sans écrire de JavaScript, ajoutez \`data-pt-event\` à l'élément (ou à l'un de ses parents). Chaque clic envoie un événement du nom indiqué (100 caractères au plus), avec la propriété \`selector\` :

${fence}html
<button data-pt-event="cta_click">Essayer</button>
${fence}

Sur le web, un \`track\` appelé avant \`init\` est ignoré. Avec la mesure exemptée, un \`track\` (ou un \`data-pt-event\`) d'un visiteur qui n'a pas encore accepté la mesure d'audience n'est pas envoyé, ni maintenant ni plus tard ; l'option \`debug\` l'indique une fois dans la console. Les événements sont envoyés par lots, puis visibles dans [Événements en direct](/events/live).`,
    },
    {
      id: 'proprietes',
      title: 'Propriétés',
      body: `- Mettez des propriétés **à plat** : \`{ plan: 'pro' }\`. Les filtres et les répartitions du dashboard lisent les clés de premier niveau ; un objet imbriqué ne peut pas être filtré.
- Envoyez les montants et les compteurs comme des **nombres** (\`12\`, pas \`"12"\`). Les agrégats somme, moyenne, minimum, maximum et percentiles de [Tendances](/trends) ne lisent que les nombres.
- Évitez les noms réservés : \`url\`, \`referrer\`, \`lang\`, \`viewport_w\`, \`viewport_h\`, \`os\`, \`os_version\`, \`browser\`, \`browser_version\`, \`device_model\`, \`platform\`, \`app_version\`, \`app_build\`, \`network\`, \`orientation\` et \`utm_*\`. Le SDK les remplit seul, et une de vos propriétés du même nom prend leur place.
- N'envoyez pas de données personnelles (e-mail, nom, adresse) dans les propriétés d'événement. Utilisez \`identify\` pour relier l'événement à une personne.

Le nom de l'événement doit faire 1 à 200 caractères. Le serveur refuse un événement dont le nom est vide ou plus long, ou dont les propriétés ne sont pas un objet.`,
    },
    {
      id: 'nommage',
      title: 'Conventions de nommage',
      body: `Ces règles sont des recommandations, pas des contraintes du produit. Leur but est de garder des noms que vous retrouverez dans six mois.

- Écrivez en \`snake_case\`, en minuscules, en anglais ou en français, mais gardez la même langue partout.
- Nommez \`objet_action\` au passé : \`signup_completed\`, \`invoice_paid\`, \`plan_selected\`.
- Ne commencez jamais par \`$\` : ce préfixe est réservé au SDK.
- Mettez ce qui varie dans les propriétés, pas dans le nom : \`plan_selected\` avec \`plan: 'pro'\`, et non \`plan_pro_selected\`.
- Ne mettez ni identifiant, ni date, ni donnée personnelle dans le nom.
- Gardez un nom stable. Le renommer coupe l'historique : les entonnoirs et les tendances comptent par nom.

Tenez la liste de vos événements dans un document partagé, avec leurs propriétés.`,
    },
    {
      id: 'reserves',
      title: 'Événements réservés',
      body: `Le SDK envoie lui-même ces événements. Les noms en \`$\` sont réservés : n'en créez pas.

- \`$pageview\` : une page vue, au chargement et à chaque changement d'URL (API History et retour arrière), dès que l'URL nettoyée change. Propriétés : \`url\`, \`referrer\`, \`utm_*\`.
- \`$screen\` : un écran Android (propriété \`name\`).
- \`$autocapture\` : un clic. Propriétés : \`selector\`, \`x\`, \`y\`, \`tag\`, \`pt_event\`. Le texte de l'élément n'est jamais enregistré. Alimente les [Heatmaps](/heatmaps).
- \`$scroll_depth\` : la profondeur de scroll maximale (\`max_pct\`), une fois par page vue.
- \`$rageclick\` : au moins 3 clics en moins d'une seconde dans un rayon de 30 pixels.
- \`$deadclick\` : un clic sur un lien, un bouton ou un élément \`data-pt-event\` qui ne change ni la page ni l'adresse en moins d'une seconde.
- \`$errorclick\` : un clic suivi d'un \`$error\` dans la seconde. Propriétés : la position du clic, \`fingerprint\` et \`type\` de l'erreur.
- \`$error\` : une erreur JavaScript non interceptée, un rejet de promesse non géré (20 par chargement de page au plus) ou un plantage Android. Propriétés : \`message\`, \`stack\`, \`type\`, \`fingerprint\`, \`release\`. Voir [Erreurs](/errors).
- \`$web_vitals\` : \`lcp\`, \`inp\` et \`cls\` de la page.
- \`$network\` : un appel \`fetch\` ou XHR (\`method\`, \`url\`, \`status\`, \`duration_ms\`). Les appels vers SheepTrack sont exclus.
- \`$console\` : un message de console (\`level\`, \`message\`), par défaut \`warn\` et \`error\`.
- \`$identify\` : un appel à \`identify\`.
- \`$feature_flag_called\` : la première évaluation d'un flag dans une session.
- \`$session_end\` : la fin d'une session Android.

Les options \`pageviews\`, \`autocapture\`, \`errors\`, \`network\`, \`vitals\`, \`frustration\` et \`console\` de \`init\` coupent chacune une partie de ces événements.`,
    },
  ],
  related: ['installer-sdk-web', 'installer-android', 'identifier-utilisateurs', 'tendances-et-evenements', 'entonnoirs'],
};

export default guide;
