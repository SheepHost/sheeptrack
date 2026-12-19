import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSlot, periodDays, periodFor, zonedInstant, type SlotRule } from './slots.js';

const at = (iso: string) => new Date(iso);
const iso = (d: Date) => d.toISOString();
const PARIS = 'Europe/Paris';

test('weekly: the next Monday at the chosen local hour, strictly after the reference instant', () => {
  const rule: SlotRule = { frequency: 'weekly', weekday: 1, hour: 8, timeZone: PARIS };
  // Wednesday 2026-12-16: next Monday is the 21st, 08:00 Paris = 07:00 UTC (winter).
  assert.equal(iso(nextSlot(rule, at('2026-12-16T10:00:00Z'))), '2026-12-21T07:00:00.000Z');
  // Exactly on the slot: the following week (a slot is never handed out twice).
  assert.equal(iso(nextSlot(rule, at('2026-12-21T07:00:00Z'))), '2026-12-28T07:00:00.000Z');
  // One millisecond before: the slot itself.
  assert.equal(iso(nextSlot(rule, at('2026-12-21T06:59:59.999Z'))), '2026-12-21T07:00:00.000Z');
  // Same weekday, hour already past: next week.
  assert.equal(iso(nextSlot(rule, at('2026-12-21T09:00:00Z'))), '2026-12-28T07:00:00.000Z');
});

test('weekly: Sunday (7) and the local day, not the UTC day, decide', () => {
  const rule: SlotRule = { frequency: 'weekly', weekday: 7, hour: 1, timeZone: 'Pacific/Auckland' }; // UTC+13 in December
  // 2026-12-19 12:00 UTC is already Sunday the 20th in Auckland, 01:00 local is 2026-12-19T12:00Z.
  assert.equal(iso(nextSlot(rule, at('2026-12-19T11:59:00Z'))), '2026-12-19T12:00:00.000Z');
  assert.equal(iso(nextSlot(rule, at('2026-12-19T12:00:00Z'))), '2026-12-26T12:00:00.000Z');
});

test('monthly: the 1st of the month, December rolls into January, a zone behind UTC keeps its own day', () => {
  const rule: SlotRule = { frequency: 'monthly', hour: 9, timeZone: PARIS };
  assert.equal(iso(nextSlot(rule, at('2026-12-17T10:00:00Z'))), '2027-01-01T08:00:00.000Z');
  assert.equal(iso(nextSlot(rule, at('2027-01-01T08:00:00Z'))), '2027-02-01T08:00:00.000Z');
  assert.equal(iso(nextSlot(rule, at('2026-12-01T07:59:59Z'))), '2026-12-01T08:00:00.000Z');
  const la: SlotRule = { frequency: 'monthly', hour: 7, timeZone: 'America/Los_Angeles' };
  // Jan 1st 07:00 in Los Angeles is 15:00 UTC; at 2026-12-31 20:00 UTC it is still Dec 31 in LA.
  assert.equal(iso(nextSlot(la, at('2026-12-31T20:00:00Z'))), '2027-01-01T15:00:00.000Z');
});

test('daylight saving: the local hour is kept across the change, a skipped hour lands after the gap, a repeated hour is the first one', () => {
  // Europe/Paris springs forward on 2027-03-28 (02:00 -> 03:00) and falls back on 2027-10-31 (03:00 -> 02:00).
  assert.equal(iso(zonedInstant({ y: 2027, m: 3, d: 27 }, 8, PARIS)), '2027-03-27T07:00:00.000Z'); // CET
  assert.equal(iso(zonedInstant({ y: 2027, m: 3, d: 29 }, 8, PARIS)), '2027-03-29T06:00:00.000Z'); // CEST
  assert.equal(iso(zonedInstant({ y: 2027, m: 3, d: 28 }, 2, PARIS)), '2027-03-28T01:00:00.000Z'); // 02:00 does not exist: 03:00 CEST
  assert.equal(iso(zonedInstant({ y: 2027, m: 10, d: 31 }, 2, PARIS)), '2027-10-31T00:00:00.000Z'); // 02:00 happens twice: the first (CEST)
  // A weekly Sunday 02:00 report keeps firing once per week through the gap and the fold.
  const rule: SlotRule = { frequency: 'weekly', weekday: 7, hour: 2, timeZone: PARIS };
  const seen: string[] = [];
  let t = at('2027-03-20T00:00:00Z');
  for (let i = 0; i < 4; i++) { t = nextSlot(rule, t); seen.push(iso(t)); }
  assert.deepEqual(seen, ['2027-03-21T01:00:00.000Z', '2027-03-28T01:00:00.000Z', '2027-04-04T00:00:00.000Z', '2027-04-11T00:00:00.000Z']);
  let u = at('2027-10-24T12:00:00Z'); const fall: string[] = [];
  for (let i = 0; i < 3; i++) { u = nextSlot(rule, u); fall.push(iso(u)); }
  assert.deepEqual(fall, ['2027-10-31T00:00:00.000Z', '2027-11-07T01:00:00.000Z', '2027-11-14T01:00:00.000Z']);
});

test('slots always move forward, whatever the zone, hour and reference', () => {
  for (const timeZone of ['UTC', PARIS, 'America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Kiritimati']) {
    for (const rule of [{ frequency: 'weekly', weekday: 3, hour: 0, timeZone }, { frequency: 'weekly', weekday: 7, hour: 23, timeZone }, { frequency: 'monthly', hour: 2, timeZone }] as SlotRule[]) {
      let t = at('2026-12-01T00:00:00Z');
      for (let i = 0; i < 60; i++) {
        const n = nextSlot(rule, t);
        assert.ok(n.getTime() > t.getTime(), `${timeZone} ${rule.frequency} ${iso(t)}`);
        assert.ok(n.getTime() - t.getTime() <= 32 * 86_400_000, `${timeZone} ${rule.frequency} jumped from ${iso(t)} to ${iso(n)}`);
        t = n;
      }
    }
  }
});

test('periods: weekly covers the 7 whole days before the slot day, monthly the whole previous month, with the period before for the change', () => {
  const w = periodFor('weekly', at('2026-12-21T07:00:00Z'), PARIS); // Monday 08:00 Paris
  assert.deepEqual([iso(w.from), iso(w.to), iso(w.previousFrom), iso(w.previousTo)], ['2026-12-13T23:00:00.000Z', '2026-12-20T23:00:00.000Z', '2026-12-06T23:00:00.000Z', '2026-12-13T23:00:00.000Z']);
  assert.deepEqual(periodDays(w, PARIS), { from: { y: 2026, m: 12, d: 14 }, to: { y: 2026, m: 12, d: 20 } });
  const m = periodFor('monthly', at('2027-01-01T08:00:00Z'), PARIS);
  assert.deepEqual([iso(m.from), iso(m.to), iso(m.previousFrom), iso(m.previousTo)], ['2026-11-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z', '2026-10-31T23:00:00.000Z', '2026-11-30T23:00:00.000Z']);
  assert.deepEqual(periodDays(m, PARIS), { from: { y: 2026, m: 12, d: 1 }, to: { y: 2026, m: 12, d: 31 } });
  // February of a leap year, and a week that crosses the spring change (a 167 h week is still 7 calendar days).
  const feb = periodFor('monthly', at('2028-03-01T08:00:00Z'), 'UTC');
  assert.deepEqual([iso(feb.from), iso(feb.to)], ['2028-02-01T00:00:00.000Z', '2028-03-01T00:00:00.000Z']);
  const dst = periodFor('weekly', at('2027-03-29T06:00:00Z'), PARIS);
  assert.deepEqual([iso(dst.from), iso(dst.to)], ['2027-03-21T23:00:00.000Z', '2027-03-28T22:00:00.000Z']);
});

test('a test mail sent at any moment covers a complete period that ended before it', () => {
  for (const now of ['2026-12-17T13:00:00Z', '2026-12-21T00:30:00Z', '2027-01-01T00:00:00Z']) {
    for (const f of ['weekly', 'monthly'] as const) {
      const p = periodFor(f, at(now), PARIS);
      assert.ok(p.to.getTime() <= at(now).getTime() + 60 * 60_000, `${f} ${now}`);
      assert.ok(p.from.getTime() < p.to.getTime());
      assert.equal(p.previousTo.getTime(), p.from.getTime());
    }
  }
});
