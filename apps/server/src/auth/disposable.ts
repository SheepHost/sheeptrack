/** Small embedded list of throwaway e-mail providers (FR-ORG-11). shortcut: not exhaustive, extend or plug a maintained list if abuse shows up. */
const DISPOSABLE = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org', 'sharklasers.com', '10minutemail.com', '10minutemail.net',
  'tempmail.com', 'temp-mail.org', 'temp-mail.io', 'throwawaymail.com', 'yopmail.com', 'yopmail.fr', 'trashmail.com', 'trashmail.net',
  'getnada.com', 'nada.email', 'dispostable.com', 'maildrop.cc', 'fakeinbox.com', 'mintemail.com', 'mohmal.com', 'emailondeck.com',
  'tempail.com', 'tempinbox.com', 'burnermail.io', 'spamgourmet.com', 'mailnesia.com', 'mytemp.email', 'discard.email', 'moakt.com',
  'tmpmail.org', 'tmpmail.net', 'mail.tm', 'inboxkitten.com', 'emailfake.com', 'fakemail.net', 'jetable.org', 'cool.fr.nf', 'getairmail.com',
]);

export function isDisposable(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  const parts = domain.split('.');
  // also catches subdomains (x.mailinator.com)
  return parts.some((_, i) => DISPOSABLE.has(parts.slice(i).join('.')));
}
