import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertLevel, quotaAlerts } from './quota-alerts.js';
import { formatAmount, mailLocale, quotaMail } from './mail-text.js';

test('alertLevel: just under, exactly at and just over 80 % and 100 %', () => {
  assert.equal(alertLevel(799, 1000), null);
  assert.equal(alertLevel(800, 1000), 80);
  assert.equal(alertLevel(999, 1000), 80);
  assert.equal(alertLevel(1000, 1000), 100);
  assert.equal(alertLevel(5000, 1000), 100);
  // 80 % of a quota that is not a multiple of 5: 80 % of 7 is 5.6, so 6 is the first count at or above it
  assert.equal(alertLevel(5, 7), null);
  assert.equal(alertLevel(6, 7), 80);
  // large byte quotas stay exact
  assert.equal(alertLevel(85_899_345_919, 107_374_182_400), null);
  assert.equal(alertLevel(85_899_345_920, 107_374_182_400), 80);
});

test('alertLevel: no quota, unlimited, or a quota of 0 never alerts', () => {
  assert.equal(alertLevel(10, undefined), null);
  assert.equal(alertLevel(10, null), null);
  assert.equal(alertLevel(0, 0), null);
  assert.equal(alertLevel(10, 0), null);
  assert.equal(alertLevel(0, 1), null);
});

test('quotaAlerts: one entry per quota at 80 % or more, in a fixed order', () => {
  const out = quotaAlerts({ events: 950, replay_sessions: 10, replay_bytes: 2000, flag_evaluations: 10 ** 9 },
    { events_per_month: 1000, replay_sessions_per_month: 100, replay_bytes_per_month: 2000 });
  assert.deepEqual(out, [
    { metric: 'events', level: 80, used: 950, limit: 1000 },
    { metric: 'replay_bytes', level: 100, used: 2000, limit: 2000 },
  ]);
  assert.deepEqual(quotaAlerts({}, {}), []);
});

test('mail text: language, numbers and the reset date', () => {
  assert.equal(mailLocale('fr'), 'fr');
  assert.equal(mailLocale(null), 'en');
  assert.equal(mailLocale('de'), 'en');
  assert.equal(formatAmount('en', 'events', 1234567), '1,234,567');
  assert.equal(formatAmount('en', 'replay_bytes', 524_288_000), '500 MB');
  assert.equal(formatAmount('fr', 'replay_bytes', 21_474_836_480), '20 Go');
  const en = quotaMail({ locale: 'en', org: 'Acme', metric: 'events', level: 80, used: 800_000, limit: 1_000_000, period: '2026-12', url: 'https://x/organization?tab=plan' });
  assert.equal(en.subject, 'Acme: 80% of the events quota used');
  assert.match(en.text, /800,000 of 1,000,000 \(month 2026-12\)/);
  assert.match(en.text, /new events will be refused until January 1, 2027/);
  assert.match(en.text, /https:\/\/x\/organization\?tab=plan/);
  assert.doesNotMatch(en.text, /credit/i, 'no credits mentioned when they are not available');
  const fr = quotaMail({ locale: 'fr', org: 'Acme', metric: 'replay_sessions', level: 100, used: 100, limit: 100, period: '2026-12', url: 'u' });
  assert.equal(fr.subject, 'Acme : quota de replays de session atteint');
  assert.match(fr.text, /Les nouveaux replays de session sont refusés jusqu'au 1er janvier 2027/);
  const on = quotaMail({ locale: 'en', org: 'A', metric: 'events', level: 100, used: 1, limit: 1, period: '2026-02', url: 'u', creditsOn: true });
  assert.match(on.text, /Credits are on: collection goes on/);
});

test('alertLevel: NaN, negative and infinite quotas', () => {
  assert.equal(alertLevel(10, Number.NaN), null);
  assert.equal(alertLevel(10, -5), null);
  assert.equal(alertLevel(10, Number.POSITIVE_INFINITY), null);
});

test('mail text: every credits variant, 80 % and 100 %, in both languages', () => {
  const base = { org: 'Acme', metric: 'events', used: 10, limit: 10, period: '2026-12', url: 'U' } as const;
  const text = (locale: 'fr' | 'en', level: 80 | 100, creditsOn?: boolean, creditsAvailable?: boolean) => quotaMail({ ...base, locale, level, creditsOn, creditsAvailable }).text;
  assert.match(text('en', 100, false, true), /New events are refused until January 1, 2027, unless you change plan or switch credits on\./);
  assert.match(text('en', 100, false, false), /unless you change plan\.\n/);
  assert.match(text('en', 100, true, true), /Credits are on: collection goes on/);
  assert.match(text('en', 80, false, true), /At 100%, new events will be refused until January 1, 2027, unless credits are on\./);
  assert.match(text('en', 80, false, false), /refused until January 1, 2027\.\n/);
  assert.match(text('en', 100, false, true), /Change plan or manage credits: U/);
  assert.match(text('fr', 100, false, true), /Les nouveaux événements sont refusés jusqu'au 1er janvier 2027, sauf si vous changez d'offre ou activez les crédits\./);
  assert.match(text('fr', 100, true), /Les crédits sont activés/);
  assert.match(text('fr', 80, false, true), /À 100 %, les nouveaux événements seront refusés jusqu'au 1er janvier 2027, sauf si les crédits sont activés\./);
  assert.match(text('fr', 80), /janvier 2027\.\n/);
});
