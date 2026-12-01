import { describe, expect, it } from 'vitest';
import { Issue } from '../../core/api-observe';
import { canTransition, isStatusFilter, parseIssueParams, toIssuesQuery, withStatus } from './errors.logic';

const b = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-02T00:00:00Z') };
const issue = { id: 'i', status: 'open', lastVersion: '1.5.0', resolvedVersion: null } as Issue;

describe('issues list', () => {
  it('maps the status filter and the global version to the API query', () => {
    const q = toIssuesQuery({ status: 'active', sort: 'count', q: null }, { version: '1.4.0' }, b, 'cur');
    expect(q).toMatchObject({ status: 'open,regressed', sort: 'count', version: '1.4.0', cursor: 'cur' });
    expect(q.q).toBeUndefined();
    expect(isStatusFilter('nope')).toBe(false);
  });
  it('resolving pins the latest version seen; reopening clears it', () => {
    const r = withStatus(issue, 'resolved');
    expect(r).toMatchObject({ status: 'resolved', resolvedVersion: '1.5.0' });
    expect(withStatus(r, 'open').resolvedVersion).toBeNull();
  });
  it('offers only meaningful transitions', () => {
    expect(canTransition('open', 'open')).toBe(false);
    expect(canTransition('regressed', 'open')).toBe(false);
    expect(canTransition('resolved', 'open')).toBe(true);
    expect(canTransition('ignored', 'resolved')).toBe(true);
  });
});

describe('status filter from the URL', () => {
  it('accepts its own keys only, not what the prototype chain offers', () => {
    for (const ok of ['active', 'resolved', 'ignored', 'all']) expect(isStatusFilter(ok)).toBe(true);
    for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', '', 1, null, undefined]) expect(isStatusFilter(bad)).toBe(false);
    expect(parseIssueParams({ status: 'constructor' }).status).toBe('active');
    expect(parseIssueParams({ status: '__proto__' }).status).toBe('active');
  });
});
