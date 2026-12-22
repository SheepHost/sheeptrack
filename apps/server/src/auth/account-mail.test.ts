import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existingAccountMail, invitationMail, passwordResetMail, verificationMail } from './account-mail.js';
import { defaultOrgName } from './auth.service.js';

const URL_ = 'https://app.example.com/x?token=abc_-1';

test('each account mail exists in French and English, with the link alone at the end of its line', () => {
  for (const [locale, hello] of [['fr', 'Bonjour,'], ['en', 'Hello,']] as const) {
    const mails = [verificationMail(locale, URL_, 48), existingAccountMail(locale, URL_), passwordResetMail(locale, URL_, 60), invitationMail({ locale, org: 'Acme', role: 'admin', inviter: 'Zoé', url: URL_, days: 7 })];
    for (const m of mails) {
      assert.ok(m.text.startsWith(`${hello}\n\n`), m.text);
      assert.ok(m.text.includes(` ${URL_}\n`), m.text);
      assert.ok(m.subject && !m.subject.includes('\n'));
    }
  }
  assert.match(verificationMail('fr', URL_, 48).text, /dans les 48 heures/);
  assert.match(passwordResetMail('en', URL_, 60).text, /within 60 minutes/);
});

test('invitation: who invites, the role in words, and names that cannot break the message', () => {
  const m = invitationMail({ locale: 'fr', org: 'Ferme "du Nord"\r\nBcc: x@example.com', role: 'viewer', inviter: 'Zoé\nMartin', url: URL_, days: 7 });
  assert.equal(m.subject, 'Invitation à rejoindre Ferme "du Nord" Bcc: x@example.com sur SheepTrack');
  assert.match(m.text, /Zoé Martin vous invite à rejoindre l'organisation « Ferme "du Nord" Bcc: x@example\.com » sur SheepTrack en tant que lecteur\./);
  assert.match(invitationMail({ locale: 'en', org: 'Acme', role: 'owner', url: URL_, days: 7 }).text, /^You have been invited to join the organization “Acme” on SheepTrack as an owner\.$/m);
});

test('default organization name: the name, else the local part of the address; never longer than a name may be', () => {
  assert.equal(defaultOrgName('Alice', 'alice@example.com'), 'Alice');
  assert.equal(defaultOrgName('  ', 'alice.b@example.com'), 'alice.b');
  assert.equal(defaultOrgName(undefined, 'alice@example.com'), 'alice');
  assert.equal(defaultOrgName('x'.repeat(300), 'a@example.com').length, 100);
});
