// The contract texts of the hosted offer, read from files (LEGAL_DIR): parsing and rules, without Nest nor database.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const LEGAL_LANGUAGES = ['fr', 'en'] as const;
export type LegalLanguage = (typeof LEGAL_LANGUAGES)[number];

export interface LegalDocument {
  language: LegalLanguage;
  version: string;
  /** YYYY-MM-DD, from the front matter. */
  date: string;
  /** Exact content of the file, front matter included: what is stored, downloaded and hashed. */
  text: string;
  /** SHA-256 of `text` in UTF-8: `sha256sum` of the downloaded file gives the same value. */
  sha256: string;
}
type Bilingual = Record<LegalLanguage, string>;
export interface Subprocessor { name: string; purpose: Bilingual; data?: Bilingual; location: Bilingual; transfer: Bilingual; optional: boolean; link?: string }

/** Why the agreement cannot be accepted right now; null when it can. */
export type LegalProblem = 'missing' | 'draft' | 'mismatch' | null;
export interface LegalDocuments { documents: Record<LegalLanguage, LegalDocument | null>; subprocessors: Subprocessor[] | null; problem: LegalProblem }

export const isDraft = (version: string) => /draft|brouillon/i.test(version);

/** A document from the content of its file. Throws when the front matter has no `version`, or no valid `date`. */
export function parseLegalDocument(language: LegalLanguage, text: string): LegalDocument {
  const { fields, body } = splitFrontMatter(text);
  const { version, date } = fields;
  if (!version || version.length > 60) throw new Error('the front matter needs a "version" of at most 60 characters');
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toJSON()?.slice(0, 10) !== date) throw new Error('the front matter needs a "date" as YYYY-MM-DD');
  if (!body.trim()) throw new Error('the text is empty');
  return { language, version, date, text, sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
}

/** `--- key: value ---` at the top of the file, and what follows it. */
export function splitFrontMatter(text: string): { fields: Record<string, string>; body: string } {
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/);
  const end = lines[0]?.trim() === '---' ? lines.findIndex((l, i) => i > 0 && l.trim() === '---') : -1;
  if (end < 0) return { fields: {}, body: lines.join('\n') };
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const at = line.indexOf(':');
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return { fields, body: lines.slice(end + 1).join('\n').replace(/^\n+/, '') };
}

/** The list as published. Throws on an entry without a name or a text in one language; unknown fields are left out. */
export function parseSubprocessors(raw: string): Subprocessor[] {
  const list: unknown = JSON.parse(raw);
  if (!Array.isArray(list)) throw new Error('expected an array');
  return list.map((entry: Record<string, unknown> | null, i) => {
    const both = (key: string): Bilingual => {
      const v = entry?.[key] as Partial<Bilingual> | undefined;
      if (typeof v?.fr !== 'string' || typeof v.en !== 'string') throw new Error(`entry ${i + 1}: "${key}" needs "fr" and "en"`);
      return { fr: v.fr, en: v.en };
    };
    if (typeof entry?.name !== 'string' || !entry.name) throw new Error(`entry ${i + 1}: "name" is missing`);
    const link = typeof entry.link === 'string' && entry.link.startsWith('https://') ? entry.link : undefined;
    return {
      name: entry.name, purpose: both('purpose'), ...(entry.data === undefined ? {} : { data: both('data') }), location: both('location'), transfer: both('transfer'),
      optional: entry.optional === true, ...(link ? { link } : {}),
    };
  });
}

/**
 * Reads the three files. Never throws: a file that is missing or malformed is null and reported to `warn`. The agreement can be accepted
 * only when everything it refers to is there, both languages are the same version and date, and that version is not a draft.
 */
export async function readLegalDocuments(dir: string, warn: (message: string) => void): Promise<LegalDocuments> {
  const read = async <T>(file: string, parse: (raw: string) => T): Promise<T | null> => {
    try { return parse(await readFile(join(dir, file), 'utf8')); } catch (e) { warn(`${file}: ${(e as Error).message}`); return null; }
  };
  const [fr, en, subprocessors] = await Promise.all([
    read('dpa.fr.md', (raw) => parseLegalDocument('fr', raw)), read('dpa.en.md', (raw) => parseLegalDocument('en', raw)), read('subprocessors.json', parseSubprocessors),
  ]);
  const problem: LegalProblem = !fr || !en || !subprocessors ? 'missing'
    : isDraft(fr.version) || isDraft(en.version) ? 'draft'
      : fr.version !== en.version || fr.date !== en.date ? 'mismatch' : null;
  return { documents: { fr, en }, subprocessors, problem };
}
