import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creditAlertState, CreditSettingsError, creditsAvailable, creditsUsable, ledgerActor, parseCreditPacks, parseCreditRates, pointsFor, storedPacks, storedRates, unitsIn, unpaidSessionStatus } from './credits.js';
import { creditMail } from './mail-text.js';

const RATES = { events_per_1000: 5, replay_session: 2, replay_100mb: 10 };
const MB100 = 100 * 1024 * 1024;

test('units: only whole units are charged (just under, exactly at, just over one unit)', () => {
  assert.equal(unitsIn('events', 999), 0);
  assert.equal(unitsIn('events', 1000), 1);
  assert.equal(unitsIn('events', 1001), 1);
  assert.equal(unitsIn('events', 0), 0);
  assert.equal(unitsIn('events', -5), 0);
  assert.equal(unitsIn('replay_sessions', 1), 1);
  assert.equal(unitsIn('replay_bytes', MB100 - 1), 0);
  assert.equal(unitsIn('replay_bytes', MB100), 1);
  assert.equal(pointsFor(RATES, 'events', 3), 15);
  assert.equal(pointsFor(RATES, 'replay_sessions', 4), 8);
  assert.equal(pointsFor(RATES, 'replay_bytes', 2), 20);
  assert.equal(pointsFor({ ...RATES, events_per_1000: 0 }, 'events', 7), 0, 'a free rate debits nothing');
});

test('packs: valid lists pass; every rule the operator can break answers a clear message', () => {
  assert.deepEqual(parseCreditPacks([{ id: 's', points: 1000, prices: { eur: 1000, usd: 1100 } }]), [{ id: 's', points: 1000, prices: { eur: 1000, usd: 1100 } }]);
  assert.deepEqual(parseCreditPacks([]), [], 'no pack: nothing sold');
  const bad: [unknown, RegExp][] = [
    ['x', /must be a list/],
    [Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, points: 1, prices: { eur: 100 } })), /at most 6/],
    [[{ id: 'S', points: 1, prices: { eur: 100 } }], /id must be/],
    [[{ id: 'a', points: 1, prices: { eur: 100 } }, { id: 'a', points: 2, prices: { eur: 200 } }], /used twice/],
    [[{ id: 'a', points: 0, prices: { eur: 100 } }], /points must be/],
    [[{ id: 'a', points: 1.5, prices: { eur: 100 } }], /points must be/],
    [[{ id: 'a', points: 1_000_000_001, prices: { eur: 100 } }], /points must be/],
    [[{ id: 'a', points: 1, prices: {} }], /at least one currency/],
    [[{ id: 'a', points: 1, prices: { EUR: 100 } }], /ISO currency/],
    [[{ id: 'a', points: 1, prices: { eur: 49 } }], /from 50/],
    [[{ id: 'a', points: 1, prices: { eur: 10.5 } }], /whole amount/],
    [[{ id: 'a', points: 1, prices: { eur: '100' } }], /whole amount/],
    [[{ id: 'a', points: 1, prices: [100] }], /prices must be/],
  ];
  for (const [raw, msg] of bad) assert.throws(() => parseCreditPacks(raw), (e: unknown) => e instanceof CreditSettingsError && msg.test((e as Error).message), String(msg));
  assert.equal(parseCreditPacks([{ id: 'a', points: 1, prices: { eur: 50 } }])[0].prices.eur, 50, 'exactly the minimum');
});

test('rates: all three keys, whole numbers from 0; unknown keys refused', () => {
  assert.deepEqual(parseCreditRates(RATES), RATES);
  assert.deepEqual(parseCreditRates({ events_per_1000: 0, replay_session: 0, replay_100mb: 0 }), { events_per_1000: 0, replay_session: 0, replay_100mb: 0 });
  assert.throws(() => parseCreditRates({ ...RATES, extra: 1 }), /unknown rate/);
  assert.throws(() => parseCreditRates({ events_per_1000: 5, replay_session: 2 }), /replay_100mb/);
  assert.throws(() => parseCreditRates({ ...RATES, replay_session: -1 }), /replay_session/);
  assert.throws(() => parseCreditRates({ ...RATES, replay_session: 0.5 }), /replay_session/);
  assert.throws(() => parseCreditRates(null), /must be an object/);
  assert.deepEqual(storedPacks('broken'), [], 'a broken row sells nothing');
  assert.equal(storedRates({}), null, 'a broken row debits nothing');
});

test('usable: on, paid plan and a positive balance; a lapsed subscription keeps its points but cannot use them', () => {
  const paid = { billingStatus: 'active', billingPlan: 'premium', billingSeats: 0, retainedPlan: null, retainedSeats: 0, retainedUntil: null };
  assert.equal(creditsAvailable(paid), true);
  assert.equal(creditsUsable({ ...paid, creditsEnabled: true, creditBalance: 1n }), true);
  assert.equal(creditsUsable({ ...paid, creditsEnabled: true, creditBalance: 0n }), false, 'balance at zero');
  assert.equal(creditsUsable({ ...paid, creditsEnabled: true, creditBalance: -3n }), false, 'below zero');
  assert.equal(creditsUsable({ ...paid, creditsEnabled: false, creditBalance: 100n }), false, 'switched off');
  assert.equal(creditsUsable({ ...paid, billingStatus: 'canceled', creditsEnabled: true, creditBalance: 100n }), false, 'lapsed');
  assert.equal(creditsUsable({ ...paid, billingPlan: 'free', creditsEnabled: true, creditBalance: 100n }), false, 'free');
  assert.equal(creditsUsable({ ...paid, billingPlan: 'starter', creditsEnabled: true, creditBalance: 100n }), false, 'starter: the points wait for Premium or Enterprise');
  assert.equal(creditsAvailable({ ...paid, billingPlan: 'enterprise', billingSeats: 3 }), true);
});

test('balance e-mail state: zero at or below 0, low under 20 % of the last pack, none without a pack bought', () => {
  assert.equal(creditAlertState(0, 1000), 'zero');
  assert.equal(creditAlertState(-5, null), 'zero');
  assert.equal(creditAlertState(199, 1000), 'low');
  assert.equal(creditAlertState(200, 1000), null, 'exactly 20 %');
  assert.equal(creditAlertState(1, null), null, 'only grants so far: no low state');
  const fr = creditMail({ locale: 'fr', org: 'Acme', state: 'zero', balance: -12, url: 'u' });
  assert.equal(fr.subject, 'Acme : crédits épuisés');
  assert.match(fr.text, /-12 points/);
  assert.match(creditMail({ locale: 'en', org: 'Acme', state: 'low', balance: 150, url: 'u' }).text, /150 points left/);
});

test('ledgerActor: operator, member, or system', () => {
  assert.equal(ledgerActor('operator:5b0c'), 'operator');
  assert.equal(ledgerActor('user:9f2e'), 'user');
  assert.equal(ledgerActor('system:stripe'), 'system');
  assert.equal(ledgerActor('system:credits'), 'system');
  assert.equal(ledgerActor(''), 'system');
  assert.equal(ledgerActor('operator'), 'system', 'the prefix needs its colon');
  assert.equal(ledgerActor('User:1'), 'system');
});

test('unpaidSessionStatus: expired closes, complete and unpaid is open, anything else keeps the status', () => {
  assert.equal(unpaidSessionStatus({ status: 'expired', payment_status: 'unpaid' }, 'open'), 'expired');
  assert.equal(unpaidSessionStatus({ status: 'expired' }, 'creating'), 'expired');
  assert.equal(unpaidSessionStatus({ status: 'complete', payment_status: 'unpaid' }, 'creating'), 'open');
  assert.equal(unpaidSessionStatus({ status: 'complete', payment_status: 'no_payment_required' }, 'creating'), 'creating');
  assert.equal(unpaidSessionStatus({ status: 'open', payment_status: 'unpaid' }, 'creating'), 'creating');
  assert.equal(unpaidSessionStatus({}, 'failed'), 'failed');
});
