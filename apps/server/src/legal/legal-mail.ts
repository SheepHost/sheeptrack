// Copy of the accepted agreement for the person who accepted it, in the language of the text. Plain text: the message is part of the proof.
import type { Mail } from '../auth/account-mail.js';
import type { LegalLanguage } from './legal-documents.js';

const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();

export interface AcceptanceMailInput {
  language: LegalLanguage; organization: string; version: string; documentDate: string; acceptedAt: Date; sha256: string; text: string; url: string;
  legalName: string; address: string; registrationNumber: string | null; country: string; signatoryName: string; signatoryTitle: string;
}

export function acceptanceMail(a: AcceptanceMailInput): Mail {
  const fr = a.language === 'fr', org = oneLine(a.organization);
  const at = `${a.acceptedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const country = new Intl.DisplayNames([a.language], { type: 'region' }).of(a.country) ?? a.country;
  const rows: [string, string | null][] = fr
    ? [['Organisation', org], ['Version', `${a.version} (${a.documentDate})`], ['Acceptée le', at], ['Client', a.legalName], ['Adresse', a.address], ["Numéro d'immatriculation", a.registrationNumber], ['Pays', country], ['Signataire', `${a.signatoryName}, ${a.signatoryTitle}`], ['Empreinte SHA-256 du texte', a.sha256]]
    : [['Organization', org], ['Version', `${a.version} (${a.documentDate})`], ['Accepted on', at], ['Customer', a.legalName], ['Address', a.address], ['Registration number', a.registrationNumber], ['Country', country], ['Signatory', `${a.signatoryName}, ${a.signatoryTitle}`], ['SHA-256 of the text', a.sha256]];
  return {
    subject: fr ? `Contrat de traitement des données accepté pour ${org}` : `Data processing agreement accepted for ${org}`,
    text: [
      fr ? 'Bonjour,' : 'Hello,', '',
      fr ? `Vous avez accepté le contrat de traitement des données pour l'organisation « ${org} ». Gardez ce message : il contient le texte accepté.`
        : `You accepted the data processing agreement for the organization “${org}”. Keep this message: it holds the accepted text.`, '',
      ...rows.filter(([, v]) => v).map(([k, v]) => `${k}${fr ? ' ' : ''}: ${oneLine(v!)}`), '',
      `${fr ? 'Copie à imprimer ou à télécharger :' : 'Copy to print or download:'} ${a.url}`, '',
      '-'.repeat(60), '', a.text,
    ].join('\n'),
  };
}
