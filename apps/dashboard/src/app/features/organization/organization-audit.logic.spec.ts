import { describe, expect, it } from 'vitest';
import { auditParams } from './organization.api';
import { EMPTY_AUDIT_FORM, dayInstant, toFilters } from './organization-audit.logic';

describe('dayInstant', () => {
  it('turns a picked day into local midnight, or the next one with plusDays', () => {
    expect(dayInstant('2026-12-01')).toBe(new Date(2026, 11, 1).toISOString());
    expect(dayInstant('2026-12-31', 1)).toBe(new Date(2027, 0, 1).toISOString());
    expect(dayInstant('2026-02-28', 1)).toBe(new Date(2026, 2, 1).toISOString());
  });
  it('ignores an empty or malformed day', () => {
    for (const bad of ['', '2026-1-1', 'tomorrow', '2026-12-01T10:00']) expect(dayInstant(bad)).toBeUndefined();
  });
});

describe('toFilters', () => {
  it('trims text and includes the last day picked', () => {
    const r = toFilters({ actor: ' user:a ', action: 'member.*', q: ' bill ', from: '2026-12-01', to: '2026-12-01' });
    expect(r).toEqual({ filters: { actor: 'user:a', action: 'member.*', q: 'bill', from: new Date(2026, 11, 1).toISOString(), to: new Date(2026, 11, 2).toISOString() } });
  });
  it('finds a member by the e-mail the list shows, and leaves anything else as typed', () => {
    const members = [{ userId: 'u1', email: 'Ada@example.com' }];
    const actor = (v: string) => (toFilters({ ...EMPTY_AUDIT_FORM, actor: v }, members) as { filters: { actor: string } }).filters.actor;
    expect(actor(' ada@example.com ')).toBe('user:u1');
    expect(actor('bob@example.com')).toBe('bob@example.com');
    expect(actor('apikey:k1')).toBe('apikey:k1');
  });
  it('accepts an open range, refuses a reversed one', () => {
    expect(toFilters(EMPTY_AUDIT_FORM)).toEqual({ filters: { actor: '', action: '', q: '', from: undefined, to: undefined } });
    expect(toFilters({ ...EMPTY_AUDIT_FORM, from: '2026-12-02' })).toHaveProperty('filters');
    expect(toFilters({ ...EMPTY_AUDIT_FORM, from: '2026-12-02', to: '2026-12-01' })).toEqual({ error: 'dateOrder' });
  });
});

describe('auditParams', () => {
  it('drops empty fields and encodes the rest', () => {
    expect(auditParams({ actor: '', action: 'member.*', q: 'a&b#c' }, { format: 'csv' }).toString()).toBe('action=member.*&q=a%26b%23c&format=csv');
  });
});
