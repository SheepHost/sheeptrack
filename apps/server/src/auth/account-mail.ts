/**
 * Text of the account e-mails (address confirmation, existing account, password reset, invitation), in the recipient's language when it is
 * known. Plain text, like billing/mail-text.ts. Links stay alone at the end of their line: mail clients then make them clickable whole.
 */
import type { RoleName } from '../orgs/dto.js';
import type { MailLocale } from '../billing/mail-text.js';

export interface Mail { subject: string; text: string }

/** Names typed by people: one line, no control characters, so a name cannot add lines to the message or headers to the subject. */
const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const body = (locale: MailLocale, lines: string[]) => [locale === 'fr' ? 'Bonjour,' : 'Hello,', '', ...lines, ''].join('\n');

export function verificationMail(locale: MailLocale, url: string, hours: number): Mail {
  return locale === 'fr'
    ? { subject: 'Confirmez votre adresse e-mail SheepTrack', text: body(locale, [`Confirmez votre adresse dans les ${hours} heures : ${url}`, '', "Si vous n'avez pas créé de compte SheepTrack, ignorez ce message."]) }
    : { subject: 'Confirm your SheepTrack e-mail address', text: body(locale, [`Confirm your address within ${hours} hours: ${url}`, '', 'If you did not create a SheepTrack account, ignore this e-mail.']) };
}

export function existingAccountMail(locale: MailLocale, url: string): Mail {
  return locale === 'fr'
    ? { subject: 'Vous avez déjà un compte SheepTrack', text: body(locale, ["Quelqu'un a essayé de créer un compte SheepTrack avec cette adresse, qui en a déjà un.", `Connectez-vous plutôt ici : ${url}`, '', "Si ce n'était pas vous, ignorez ce message."]) }
    : { subject: 'You already have a SheepTrack account', text: body(locale, ['Someone tried to create a SheepTrack account with this address, which already has one.', `Log in instead: ${url}`, '', 'If it was not you, you can ignore this e-mail.']) };
}

export function passwordResetMail(locale: MailLocale, url: string, minutes: number): Mail {
  return locale === 'fr'
    ? { subject: 'Réinitialisez votre mot de passe SheepTrack', text: body(locale, ["Quelqu'un a demandé à réinitialiser le mot de passe de votre compte SheepTrack.", `Choisissez-en un nouveau dans les ${minutes} minutes : ${url}`, '', "Si ce n'était pas vous, ignorez ce message : votre mot de passe ne change pas."]) }
    : { subject: 'Reset your SheepTrack password', text: body(locale, ['Someone asked to reset the password of your SheepTrack account.', `Choose a new one within ${minutes} minutes: ${url}`, '', 'If it was not you, ignore this e-mail: your password stays the same.']) };
}

const AS_ROLE: Record<MailLocale, Record<RoleName, string>> = {
  fr: { owner: 'propriétaire', admin: 'administrateur', member: 'membre', viewer: 'lecteur' },
  en: { owner: 'an owner', admin: 'an administrator', member: 'a member', viewer: 'a viewer' },
};

export interface InvitationMailInput { locale: MailLocale; org: string; role: RoleName; /** Name or address of the person who invites; undefined for an API key. */ inviter?: string; url: string; days: number }

export function invitationMail(i: InvitationMailInput): Mail {
  const org = oneLine(i.org), who = i.inviter ? oneLine(i.inviter) : '', role = AS_ROLE[i.locale][i.role];
  return i.locale === 'fr'
    ? {
      subject: `Invitation à rejoindre ${org} sur SheepTrack`,
      text: body('fr', [`${who ? `${who} vous invite` : 'Vous êtes invité'} à rejoindre l'organisation « ${org} » sur SheepTrack en tant que ${role}.`, '', `Acceptez dans les ${i.days} jours : ${i.url}`, '', "Si vous n'attendiez pas cette invitation, ignorez ce message."]),
    }
    : {
      subject: `Invitation to ${org} on SheepTrack`,
      text: body('en', [`${who ? `${who} invited you` : 'You have been invited'} to join the organization “${org}” on SheepTrack as ${role}.`, '', `Accept within ${i.days} days: ${i.url}`, '', 'If you did not expect this invitation, ignore this e-mail.']),
    };
}
