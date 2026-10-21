# Modèle de politique de confidentialité (SheepTrack, mode SaaS)

> **MODÈLE À FAIRE VALIDER JURIDIQUEMENT.** Ce document est une base de travail ; il ne constitue pas un avis juridique.
> Les éléments entre crochets [ ] sont à compléter par l'éditeur du service.

## 1. Qui traite vos données

Le responsable de traitement est [raison sociale], [adresse], [contact DPO ou responsable RGPD : e-mail].
Lorsque le service est hébergé pour un client, celui-ci est responsable de traitement et [éditeur] agit en sous-traitant (voir le contrat de sous-traitance).

## 2. Données collectées

SheepTrack collecte, pour le compte de ses clients, les données suivantes sur les sites et applications qui l'intègrent :

- événements d'usage (pages vues, clics, erreurs, indicateurs de performance) ;
- identifiant anonyme non traçant, généré côté navigateur (sans cookie par défaut) ;
- enregistrements de session (replay) : les champs de saisie et les contenus sensibles sont masqués par défaut ;
- données d'identification (identifiant utilisateur, traits) uniquement si le visiteur a donné son consentement ;
- journal de consentement (choix, horodatage, version de la bannière) ;
- adresse IP, utilisée pour une géolocalisation au niveau du pays puis supprimée ou tronquée.

Aucun corps de requête, aucun en-tête d'authentification et aucun paramètre d'URL sensible n'est enregistré.

## 3. Finalités et bases légales

| Finalité | Base légale (à confirmer) |
|---|---|
| Mesure d'audience et d'usage anonyme | intérêt légitime, ou consentement selon la configuration |
| Replay de session et analyse d'erreurs | consentement du visiteur |
| Identification et personnalisation | consentement du visiteur |
| Feature flags et expérimentations | intérêt légitime (sans donnée sensible, règles sans liste d'identifiants) |
| Sécurité et journal d'audit | intérêt légitime |

## 4. Durées de conservation

Chaque projet définit sa rétention. Par défaut : événements et replay purgés automatiquement à l'échéance ; journal de consentement [395] jours.

## 5. Destinataires et sous-traitants

Hébergement : [Sheephost], [pays]. Stockage objet : [RustFS, instance Sheephost]. La liste à jour des sous-traitants ultérieurs est fournie au client (SEC-21).

## 6. Transferts hors Union européenne

[Aucun transfert hors UE] : à confirmer selon l'infrastructure réelle.

## 7. Vos droits

Accès, rectification, effacement, limitation, opposition et portabilité. Le visiteur peut retirer son consentement à tout moment via la bannière. Les demandes se font auprès du responsable de traitement indiqué ci-dessus. SheepTrack fournit aux administrateurs l'API et l'interface d'accès et d'effacement par identifiant utilisateur, y compris les blobs de replay.

## 8. Sécurité

Masquage par défaut, chiffrement en transit (TLS) et au repos, isolation des organisations par contrôle d'accès au niveau des lignes (RLS), journalisation des actions d'administration.

## 9. Réclamation

Vous pouvez saisir la CNIL (www.cnil.fr) ou l'autorité de contrôle de votre pays.
