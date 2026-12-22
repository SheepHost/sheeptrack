import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptanceMail } from './legal-mail.js';
import { isDraft, parseLegalDocument, parseSubprocessors, readLegalDocuments, splitFrontMatter } from './legal-documents.js';

const doc = (version: string, date = '2027-01-15', body = '# Title\n\nText é.\n') => `---\nversion: "${version}"\ndate: ${date}\n---\n\n${body}`;
const entry = { name: 'Acme', purpose: { fr: 'a', en: 'b' }, location: { fr: 'a', en: 'b' }, transfer: { fr: 'a', en: 'b' }, optional: true };

test('front matter: quotes, no quotes, Windows line ends, a byte order mark, a colon in the value; a file without one', () => {
  assert.deepEqual(splitFrontMatter('\ufeff---\r\nversion: "1: a"\r\ndate: 2027-01-15\r\n---\r\n\r\nBody\r\n'), { fields: { version: '1: a', date: '2027-01-15' }, body: 'Body\n' });
  assert.deepEqual(splitFrontMatter('Body\n---\nx'), { fields: {}, body: 'Body\n---\nx' });
  assert.deepEqual(splitFrontMatter('---\nversion: 1'), { fields: {}, body: '---\nversion: 1' }, 'never closed: no front matter');
  assert.deepEqual(splitFrontMatter(''), { fields: {}, body: '' });
});

test('document: the hash is the one of the whole file; no version, no real date or no text is refused', () => {
  const text = doc('2027-01');
  const d = parseLegalDocument('fr', text);
  assert.deepEqual([d.version, d.date, d.text], ['2027-01', '2027-01-15', text]);
  assert.equal(d.sha256, createHash('sha256').update(Buffer.from(text)).digest('hex'));
  for (const bad of ['# no front matter', doc(''), doc('x'.repeat(61)), doc('1', '2027-02-30'), doc('1', '15/01/2027'), doc('1', '2027-01-15', '  \n')]) assert.throws(() => parseLegalDocument('fr', bad), bad.slice(0, 40));
});

test('drafts are recognized whatever the case', () => {
  assert.deepEqual(['2026-12-draft', 'DRAFT 2', 'brouillon', '2027-01', '1.0'].map(isDraft), [true, true, true, false, false]);
});

test('sub-processors: both languages required, unknown fields dropped, only https links', () => {
  assert.deepEqual(parseSubprocessors(JSON.stringify([{ ...entry, link: 'javascript:alert(1)', note: 'x' }])), [entry]);
  assert.equal(parseSubprocessors(JSON.stringify([{ ...entry, optional: undefined, link: 'https://a.test/dpa' }]))[0].optional, false);
  assert.deepEqual(parseSubprocessors('[]'), []);
  for (const bad of ['{}', '[null]', JSON.stringify([{ ...entry, name: '' }]), JSON.stringify([{ ...entry, location: { fr: 'a' } }]), 'nope']) assert.throws(() => parseSubprocessors(bad), bad);
});

test('the agreement can be accepted only with every file, one version, one date and no draft', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'legal-'));
  try {
    const warnings: string[] = [];
    const problem = async () => (await readLegalDocuments(dir, (m) => warnings.push(m))).problem;
    const put = (fr: string, en: string) => Promise.all([writeFile(join(dir, 'dpa.fr.md'), fr), writeFile(join(dir, 'dpa.en.md'), en)]);
    assert.equal(await problem(), 'missing');
    assert.equal(warnings.length, 3);
    await put(doc('1'), doc('1'));
    assert.equal(await problem(), 'missing', 'the list the agreement refers to is part of it');
    await writeFile(join(dir, 'subprocessors.json'), JSON.stringify([entry]));
    assert.equal(await problem(), null);
    await put(doc('1'), doc('1-draft'));
    assert.equal(await problem(), 'draft', 'one language is enough');
    await put(doc('1'), doc('2'));
    assert.equal(await problem(), 'mismatch');
    await put(doc('1'), doc('1', '2027-01-16'));
    assert.equal(await problem(), 'mismatch');
    await put(doc('1'), 'no front matter');
    assert.equal(await problem(), 'missing');
  } finally { await rm(dir, { recursive: true }); }
});

test('the files shipped with the server parse, and are drafts or a complete version', async () => {
  const dir = fileURLToPath(new URL('../../legal', import.meta.url));
  const warnings: string[] = [];
  const r = await readLegalDocuments(dir, (m) => warnings.push(m));
  assert.deepEqual(warnings, []);
  assert.ok(r.problem === null || r.problem === 'draft', String(r.problem));
  assert.equal(r.documents.fr!.text, await readFile(join(dir, 'dpa.fr.md'), 'utf8'));
});

test('copy by e-mail: the exact text, what was filled in on one line each, no header injection', () => {
  const text = doc('2027-01');
  const base = { version: '2027-01', documentDate: '2027-01-15', acceptedAt: new Date('2027-02-01T10:20:30Z'), sha256: 'a'.repeat(64), text, url: 'https://x.test/dpa/1', legalName: 'Dupuy SARL', address: '1 rue du Bac\n75007 Paris', registrationNumber: null, country: 'FR', signatoryName: 'Anne', signatoryTitle: 'Gérante' };
  const fr = acceptanceMail({ ...base, language: 'fr', organization: 'Dupuy\nBcc: x@y.test' });
  assert.ok(fr.text.endsWith(text));
  assert.match(fr.text, /Adresse : 1 rue du Bac 75007 Paris\n/);
  assert.match(fr.text, /Acceptée le : 2027-02-01 10:20 UTC\n/);
  assert.doesNotMatch(fr.text, /immatriculation/, 'an empty field is left out');
  assert.ok(!fr.subject.includes('\n'));
  const en = acceptanceMail({ ...base, language: 'en', organization: 'Dupuy', registrationNumber: 'RCS 1' });
  assert.match(en.text, /Country: France\n/);
  assert.match(en.text, /Registration number: RCS 1\n/);
});
