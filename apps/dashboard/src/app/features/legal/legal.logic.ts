import { HttpErrorResponse } from '@angular/common/http';
import { SupportGrant } from './legal.api';

/** The text to show: the file without its front matter (version and date, shown next to it). */
export const contractBody = (text: string): string => text.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---\r?\n/, '');

/** A calendar day (YYYY-MM-DD) in words, whatever the time zone of the reader. Anything else comes back as it is. */
export function dayText(lang: string, day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  // French writes the first of the month "1er"
  return Number.isNaN(at.getTime()) ? day : new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(at).replace(/^1 /, lang === 'fr' ? '1er ' : '1 ');
}

/** The exact moment of an acceptance, in UTC: the same on every printed copy. */
export function utcText(lang: string, iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : `${new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeStyle: 'medium', timeZone: 'UTC' }).format(at)} UTC`;
}

/** Message key of a refused acceptance. The first three mean that what is on screen is out of date: the page reads it again. */
export function acceptErrorKey(err: unknown): string {
  const code = err instanceof HttpErrorResponse ? err.error?.error : null;
  if (code === 'dpa_changed') return 'org.privacy.err.changed';
  if (code === 'dpa_already_accepted') return 'org.privacy.err.already';
  if (code === 'dpa_draft' || code === 'dpa_unavailable') return 'org.privacy.err.unpublished';
  return err instanceof HttpErrorResponse && err.status === 403 ? 'org.privacy.ownerOnly' : 'org.privacy.err.failed';
}

/** The accesses that let the support in now, the one that lasts longest first. */
export const activeGrants = (list: SupportGrant[], now: number): SupportGrant[] =>
  list.filter((g) => !g.revokedAt && new Date(g.expiresAt).getTime() > now).sort((a, b) => b.expiresAt.localeCompare(a.expiresAt));
