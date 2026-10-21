# Modèle de contrat de sous-traitance (article 28 RGPD), mode SaaS

> **MODÈLE À FAIRE VALIDER JURIDIQUEMENT.** Ce modèle ne remplace pas un contrat négocié par des juristes.
> Il doit être adapté à chaque client et signé avant la mise en service SaaS (SEC-21).

## Entre

**Le responsable de traitement** : [client], [adresse], [représentant].
**Le sous-traitant** : [éditeur SheepTrack], [adresse], [représentant].

## Article 1 : objet et durée

Le sous-traitant héberge et exploite le service SheepTrack pour le compte du responsable de traitement, pendant la durée du contrat de service.

## Article 2 : nature et finalités du traitement

Collecte, stockage et restitution d'événements d'usage, d'enregistrements de session masqués, de journaux de consentement et de données de feature flags, aux seules fins décrites dans l'annexe 1.

## Article 3 : instructions

Le sous-traitant ne traite les données que sur instruction documentée du responsable de traitement, y compris pour les transferts hors UE, sauf obligation légale dont il informe le responsable.

## Article 4 : confidentialité

Les personnes autorisées à traiter les données s'engagent à la confidentialité.

## Article 5 : sécurité

Le sous-traitant met en œuvre les mesures de l'annexe 2 (chiffrement en transit et au repos, contrôle d'accès par organisation, journalisation, sauvegardes quotidiennes, tests de restauration trimestriels, masquage par défaut du replay).

## Article 6 : sous-traitants ultérieurs

Le sous-traitant ne recrute un sous-traitant ultérieur qu'après information préalable du responsable, qui dispose d'un délai de [30] jours pour s'y opposer. La liste actuelle figure en annexe 3.

## Article 7 : droits des personnes

Le sous-traitant aide le responsable à répondre aux demandes d'accès et d'effacement, via l'API et l'interface, y compris les blobs de replay.

## Article 8 : violations de données

Le sous-traitant notifie toute violation de données au responsable dans un délai de [48] heures après en avoir pris connaissance.

## Article 9 : sort des données

À la fin du contrat, le sous-traitant restitue puis supprime les données dans un délai de [30] jours, sauf obligation légale de conservation. Les sauvegardes sont purgées selon leur cycle de rétention (14 jours).

## Article 10 : audit

Le responsable peut demander une fois par an les éléments démontrant le respect du présent contrat (rapports de tests, politique de sécurité, résultats des tests de fuite entre organisations).

## Annexe 1 : description du traitement

Voir le registre des traitements (modèle `registre-traitements.md`).

## Annexe 2 : mesures de sécurité

Voir le cahier des charges, section « Vie privée, sécurité et conformité » (SEC-01 à SEC-21).

## Annexe 3 : sous-traitants ultérieurs

| Sous-traitant | Rôle | Localisation |
|---|---|---|
| [Sheephost] | hébergement Dokploy | [France] |
| [RustFS, instance Sheephost] | stockage objet | [France] |

## Signatures

Pour le responsable de traitement : [nom, date, signature]
Pour le sous-traitant : [nom, date, signature]
