// Ready-made banner texts in other languages, offered by the editor as a starting point to review. They say what the French and
// English defaults of consent.lib.ts say (accept and refuse at the same level, duration, withdrawal), no more.
import type { BannerText } from './consent.lib.js';

/** `{days}` is replaced when the banner is served, as in the French and English defaults. */
export const OTHER_TEXTS: Record<string, BannerText> = {
  de: {
    title: 'Ihre Privatsphäre, Ihre Wahl',
    body: 'Mit Ihrer Einwilligung messen wir die Nutzung dieser Website, zeichnen Ihre Navigation auf, um sie erneut abzuspielen und Probleme zu beheben, und personalisieren Ihr Erlebnis. '
      + 'Sie können jede Kategorie annehmen oder ablehnen. Ohne Ihre Wahl wird kein optionaler Tracker gesetzt. '
      + 'Ihre Wahl wird {days} Tage lang gespeichert, und Sie können sie jederzeit über „Cookies verwalten“ ändern oder widerrufen.',
    accept_all: 'Alle akzeptieren', reject_all: 'Alle ablehnen', customize: 'Anpassen', save: 'Meine Auswahl speichern', manage: 'Cookies verwalten',
    refuse_measurement: 'Auch die Reichweitenmessung ablehnen',
    categories: {
      necessary: { label: 'Unbedingt erforderlich', description: 'Für das Funktionieren der Website notwendig. Sie können nicht deaktiviert werden.' },
      analytics: { label: 'Reichweitenmessung', description: 'Hilft uns zu verstehen, wie die Website genutzt wird (Seitenaufrufe, Wege durch die Website).' },
      replay: { label: 'Sitzungswiedergabe', description: 'Zeichnet Ihre Aktionen und die angezeigten Seiten auf, um sie erneut abzuspielen, Schwierigkeiten zu erkennen und die Website zu verbessern. Eingabefelder werden maskiert.' },
      personalization: { label: 'Personalisierung', description: 'Erkennt Sie bei späteren Besuchen wieder, um die angebotenen Funktionen anzupassen.' },
      marketing: { label: 'Marketing', description: 'Misst die Wirksamkeit unserer Kampagnen und bietet Ihnen passende Inhalte an.' },
    },
  },
  es: {
    title: 'Su privacidad, su elección',
    body: 'Con su consentimiento, medimos la audiencia de este sitio, grabamos su navegación para reproducirla y corregir problemas, y personalizamos su experiencia. '
      + 'Puede aceptar o rechazar cada categoría. Si no elige nada, no se instala ningún rastreador opcional. '
      + 'Su elección se conserva {days} días y puede modificarla o retirarla en cualquier momento con «Gestionar mis cookies».',
    accept_all: 'Aceptar todo', reject_all: 'Rechazar todo', customize: 'Personalizar', save: 'Guardar mi elección', manage: 'Gestionar mis cookies',
    refuse_measurement: 'Rechazar también la medición de audiencia',
    categories: {
      necessary: { label: 'Estrictamente necesarias', description: 'Imprescindibles para que el sitio funcione. No se pueden desactivar.' },
      analytics: { label: 'Medición de audiencia', description: 'Nos ayudan a entender cómo se usa el sitio (páginas vistas, recorridos).' },
      replay: { label: 'Reproducción de sesiones', description: 'Graba sus acciones y las páginas mostradas para reproducirlas, detectar las dificultades que encuentra y mejorar el sitio. Los campos de formulario se ocultan.' },
      personalization: { label: 'Personalización', description: 'Le reconoce de una visita a otra para adaptar las funciones que se le ofrecen.' },
      marketing: { label: 'Marketing', description: 'Permite medir la eficacia de nuestras campañas y ofrecerle contenidos adaptados.' },
    },
  },
  it: {
    title: 'La tua privacy, la tua scelta',
    body: 'Con il tuo consenso, misuriamo il pubblico di questo sito, registriamo la tua navigazione per riprodurla e correggere i problemi, e personalizziamo la tua esperienza. '
      + 'Puoi accettare o rifiutare ogni categoria. Se non fai alcuna scelta, non viene installato nessun tracciatore facoltativo. '
      + 'La tua scelta viene conservata per {days} giorni e puoi modificarla o revocarla in qualsiasi momento con «Gestisci i miei cookie».',
    accept_all: 'Accetta tutto', reject_all: 'Rifiuta tutto', customize: 'Personalizza', save: 'Salva le mie scelte', manage: 'Gestisci i miei cookie',
    refuse_measurement: 'Rifiuta anche la misurazione del pubblico',
    categories: {
      necessary: { label: 'Strettamente necessari', description: 'Indispensabili per il funzionamento del sito. Non possono essere disattivati.' },
      analytics: { label: 'Misurazione del pubblico', description: 'Ci aiutano a capire come viene usato il sito (pagine viste, percorsi).' },
      replay: { label: 'Riproduzione delle sessioni', description: 'Registra le tue azioni e le pagine visualizzate per riprodurle, individuare le difficoltà incontrate e migliorare il sito. I campi dei moduli sono mascherati.' },
      personalization: { label: 'Personalizzazione', description: 'Ti riconosce da una visita all’altra per adattare le funzioni che ti vengono proposte.' },
      marketing: { label: 'Marketing', description: 'Permette di misurare l’efficacia delle nostre campagne e di proporti contenuti adatti.' },
    },
  },
  nl: {
    title: 'Uw privacy, uw keuze',
    body: 'Met uw toestemming meten wij het bezoek aan deze site, nemen wij uw navigatie op om die opnieuw af te spelen en problemen op te lossen, en personaliseren wij uw ervaring. '
      + 'U kunt elke categorie accepteren of weigeren. Als u geen keuze maakt, wordt er geen optionele tracker geplaatst. '
      + 'Uw keuze wordt {days} dagen bewaard en u kunt die op elk moment wijzigen of intrekken via „Mijn cookies beheren”.',
    accept_all: 'Alles accepteren', reject_all: 'Alles weigeren', customize: 'Aanpassen', save: 'Mijn keuzes opslaan', manage: 'Mijn cookies beheren',
    refuse_measurement: 'Ook de bezoekersmeting weigeren',
    categories: {
      necessary: { label: 'Strikt noodzakelijk', description: 'Nodig om de site te laten werken. Ze kunnen niet worden uitgeschakeld.' },
      analytics: { label: 'Bezoekersmeting', description: 'Helpt ons begrijpen hoe de site wordt gebruikt (bekeken pagina’s, routes).' },
      replay: { label: 'Sessieopnames', description: 'Neemt uw handelingen en de getoonde pagina’s op om ze opnieuw af te spelen, problemen die u ondervindt op te sporen en de site te verbeteren. Formuliervelden worden afgeschermd.' },
      personalization: { label: 'Personalisatie', description: 'Herkent u bij een volgend bezoek om de aangeboden functies aan te passen.' },
      marketing: { label: 'Marketing', description: 'Meet de doeltreffendheid van onze campagnes en biedt u passende inhoud aan.' },
    },
  },
  pt: {
    title: 'A sua privacidade, a sua escolha',
    body: 'Com o seu consentimento, medimos a audiência deste site, gravamos a sua navegação para a reproduzir e corrigir problemas, e personalizamos a sua experiência. '
      + 'Pode aceitar ou recusar cada categoria. Se não fizer nenhuma escolha, não é instalado nenhum rastreador opcional. '
      + 'A sua escolha é guardada durante {days} dias e pode alterá-la ou retirá-la a qualquer momento em «Gerir os meus cookies».',
    accept_all: 'Aceitar tudo', reject_all: 'Recusar tudo', customize: 'Personalizar', save: 'Guardar as minhas escolhas', manage: 'Gerir os meus cookies',
    refuse_measurement: 'Recusar também a medição de audiência',
    categories: {
      necessary: { label: 'Estritamente necessários', description: 'Indispensáveis para o funcionamento do site. Não podem ser desativados.' },
      analytics: { label: 'Medição de audiência', description: 'Ajudam-nos a perceber como o site é utilizado (páginas vistas, percursos).' },
      replay: { label: 'Repetição de sessões', description: 'Grava as suas ações e as páginas apresentadas para as reproduzir, identificar as dificuldades que encontra e melhorar o site. Os campos de formulário são ocultados.' },
      personalization: { label: 'Personalização', description: 'Reconhece-o de uma visita para outra para adaptar as funcionalidades que lhe são propostas.' },
      marketing: { label: 'Marketing', description: 'Permite medir a eficácia das nossas campanhas e propor-lhe conteúdos adequados.' },
    },
  },
  pl: {
    title: 'Twoja prywatność, Twój wybór',
    body: 'Za Twoją zgodą mierzymy oglądalność tej strony, nagrywamy sposób, w jaki z niej korzystasz, aby go odtworzyć i naprawiać problemy, oraz personalizujemy Twoje doświadczenie. '
      + 'Możesz zaakceptować lub odrzucić każdą kategorię. Jeśli nie dokonasz wyboru, nie zostanie zapisany żaden opcjonalny element śledzący. '
      + 'Twój wybór jest przechowywany przez {days} dni i w każdej chwili możesz go zmienić lub wycofać, klikając „Zarządzaj plikami cookie”.',
    accept_all: 'Zaakceptuj wszystkie', reject_all: 'Odrzuć wszystkie', customize: 'Dostosuj', save: 'Zapisz mój wybór', manage: 'Zarządzaj plikami cookie',
    refuse_measurement: 'Odrzuć także pomiar oglądalności',
    categories: {
      necessary: { label: 'Niezbędne', description: 'Konieczne do działania strony. Nie można ich wyłączyć.' },
      analytics: { label: 'Pomiar oglądalności', description: 'Pomaga nam zrozumieć, jak korzysta się ze strony (odsłony, ścieżki).' },
      replay: { label: 'Odtwarzanie sesji', description: 'Nagrywa Twoje działania i wyświetlane strony, aby je odtworzyć, wykryć napotkane trudności i ulepszyć stronę. Pola formularzy są maskowane.' },
      personalization: { label: 'Personalizacja', description: 'Rozpoznaje Cię przy kolejnych wizytach, aby dostosować proponowane funkcje.' },
      marketing: { label: 'Marketing', description: 'Pozwala mierzyć skuteczność naszych kampanii i proponować Ci dopasowane treści.' },
    },
  },
};

/** The sentence of the exempt measurement (see EXEMPT_NOTE in consent.lib.ts) in the same languages. */
export const OTHER_NOTES: Record<string, string> = {
  de: 'Eine eingeschränkte Reichweitenmessung läuft ohne Ihre Einwilligung und auch dann weiter, wenn Sie ablehnen: aufgerufene Seiten, Klicks und Scrollen, ohne etwas in Ihrem Browser zu speichern und ohne Ihre Navigation aufzuzeichnen. Sie können auch diese ablehnen.',
  es: 'Una medición de audiencia limitada funciona sin su consentimiento y continúa aunque lo rechace todo: páginas vistas, clics y desplazamiento, sin escribir nada en su navegador y sin grabar su navegación. También puede rechazarla.',
  it: 'Una misurazione del pubblico limitata funziona senza il tuo consenso e continua se rifiuti: pagine viste, clic e scorrimento, senza scrivere nulla nel tuo browser e senza registrare la tua navigazione. Puoi rifiutare anche questa.',
  nl: 'Een beperkte bezoekersmeting werkt zonder uw toestemming en gaat door als u weigert: bekeken pagina’s, klikken en scrollen, zonder iets in uw browser op te slaan en zonder uw navigatie op te nemen. U kunt die ook weigeren.',
  pt: 'Uma medição de audiência limitada funciona sem o seu consentimento e continua se recusar: páginas vistas, cliques e deslocamento, sem escrever nada no seu navegador e sem gravar a sua navegação. Também a pode recusar.',
  pl: 'Ograniczony pomiar oglądalności działa bez Twojej zgody i trwa nadal, jeśli odmówisz: wyświetlone strony, kliknięcia i przewijanie, bez zapisywania czegokolwiek w Twojej przeglądarce i bez nagrywania Twojej nawigacji. Możesz odrzucić także ten pomiar.',
};
