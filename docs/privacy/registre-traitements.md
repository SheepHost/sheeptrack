# Modèle de registre des traitements (article 30 RGPD)

> **MODÈLE À FAIRE VALIDER JURIDIQUEMENT.** À compléter pour chaque instance SheepTrack.
> Un registre distinct est tenu par l'éditeur (en qualité de sous-traitant) et par chaque client (en qualité de responsable de traitement).

## Fiche de traitement

| Champ | Valeur (exemple à remplacer) |
|---|---|
| Nom du traitement | Mesure d'audience et replay de sessions [nom du projet] |
| Responsable de traitement | [client ou éditeur], [contact] |
| Sous-traitant | [éditeur SheepTrack], [contact] |
| Finalités | analyse d'usage, diagnostic d'erreurs, replay, feature flags |
| Personnes concernées | visiteurs du site ou de l'application [nom] |
| Catégories de données | événements d'usage, identifiant anonyme, enregistrement de session masqué, identifiant et traits (si consentement), journal de consentement, IP (géolocalisation puis suppression) |
| Données sensibles | aucune collecte volontaire ; masquage des saisies et contenus sensibles par défaut |
| Base légale | consentement (replay, identification) ; intérêt légitime (mesure anonyme) : à confirmer |
| Durée de conservation | [X] jours pour les événements, [Y] jours pour le replay, 395 jours pour le journal de consentement |
| Destinataires | personnel habilité du responsable de traitement ; sous-traitant hébergeur |
| Transferts hors UE | [non] |
| Mesures de sécurité | TLS, chiffrement au repos, RLS par organisation, argon2id, journal d'audit, conteneurs non root sans socket Docker |
| Analyse d'impact (AIPD) | [à évaluer : le replay est un traitement susceptible de présenter un risque élevé] |

## Historique

| Date | Modification | Auteur |
|---|---|---|
| [JJ/MM/AAAA] | création | [nom] |
