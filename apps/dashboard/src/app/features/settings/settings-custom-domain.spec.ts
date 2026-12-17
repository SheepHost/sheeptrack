import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';
import en from '../../i18n/en.json';
import { todo } from '../admin/admin-domains.page';
import type { AdminCustomDomain, AdminCustomDomains } from '../admin/admin.api';
import { addErrorKey, checkErrorKey, reasonKey, removeErrorKey, statusTone } from './settings-custom-domain';

const keys = en as Record<string, string>;
const err = (status: number, reason?: string) => new HttpErrorResponse({ status, error: reason ? { reason } : null });

describe('custom domain: messages', () => {
  it('a refused add names the reason, and every key exists', () => {
    for (const r of ['hostname_empty', 'hostname_invalid', 'hostname_wildcard', 'hostname_ip', 'hostname_too_long', 'hostname_apex', 'hostname_internal', 'hostname_own', 'too_many']) {
      expect(addErrorKey(err(400, r))).toBe('domain.err.' + r);
      expect(keys['domain.err.' + r]).toBeTruthy();
    }
    expect(addErrorKey(err(402))).toBe('domain.err.locked');
    expect(addErrorKey(err(409))).toBe('domain.err.duplicate');
    expect(addErrorKey(err(403))).toBe('domain.err.denied');
    expect(addErrorKey(err(0))).toBe('domain.err.offline');
    expect(addErrorKey(err(400, 'something_new'))).toBe('domain.err.generic');
    expect(addErrorKey(new Error('x'))).toBe('domain.err.generic');
    for (const k of ['locked', 'duplicate', 'denied', 'offline', 'generic']) expect(keys['domain.err.' + k]).toBeTruthy();
  });

  it('a failed check always has a line, never a blank', () => {
    for (const r of ['cname_missing', 'cname_elsewhere', 'a_elsewhere', 'txt_missing', 'txt_mismatch', 'dns_timeout', 'module_required', 'hostname_taken', 'dokploy_unreachable', 'dokploy_rejected', 'https_failed']) {
      expect(keys[reasonKey(r)]).toBeTruthy();
    }
    expect(reasonKey('later_code')).toBe('domain.reason.other');
    expect(reasonKey(null)).toBe('domain.reason.other');
    expect(keys['domain.reason.other']).toBeTruthy();
  });

  it('badge tone and a label for every state', () => {
    expect(statusTone('active')).toBe('success');
    expect(statusTone('error')).toBe('danger');
    expect(statusTone('pending_dns')).toBe('neutral');
    for (const s of ['pending_dns', 'waiting_operator', 'cert_pending', 'active', 'error', 'removed']) expect(keys['domain.status.' + s]).toBeTruthy();
  });

  it('a failed "Check now" or removal names the cause, and every key exists', () => {
    expect(checkErrorKey(429)).toBe('domain.err.tooSoon');
    expect(checkErrorKey(402)).toBe('domain.err.locked');
    expect(checkErrorKey(0)).toBe('domain.err.offline');
    expect(checkErrorKey(500)).toBe('domain.err.checkFailed');
    expect(checkErrorKey(404)).toBe('domain.err.checkFailed');
    expect(removeErrorKey(409)).toBe('domain.err.busy');
    expect(removeErrorKey(0)).toBe('domain.err.offline');
    expect(removeErrorKey(500)).toBe('domain.err.removeFailed');
    for (const s of [429, 402, 0, 500]) expect(keys[checkErrorKey(s)]).toBeTruthy();
    for (const s of [409, 0, 500]) expect(keys[removeErrorKey(s)]).toBeTruthy();
  });
});

describe('Administration > Domains: what the operator has to do by hand', () => {
  const row = (over: Partial<AdminCustomDomain>): AdminCustomDomain => ({
    id: Math.random().toString(36), hostname: 'stats.acme.com', displayName: 'stats.acme.com', status: 'pending_dns', lastError: null, lastErrorDetail: null,
    verifiedAt: null, activatedAt: null, removedAt: null, createdAt: '2026-12-17T00:00:00Z', moduleLostAt: null, inDokploy: false,
    organizationId: 'o', organizationName: 'Acme', projectName: 'Site', ...over,
  });
  const view = (mode: 'manual' | 'dokploy', domains: AdminCustomDomain[]): AdminCustomDomains => ({ mode, needsRedeploy: false, target: 'ingest.example.io', domains });

  it('manual mode: verified domains to add, removed ones to drop; pending and active ones are not tasks', () => {
    const waiting = row({ status: 'waiting_operator', verifiedAt: '2026-12-17T01:00:00Z' });
    const removed = row({ status: 'removed', verifiedAt: '2026-12-17T01:00:00Z' });
    const t = todo(view('manual', [row({}), waiting, removed, row({ status: 'active', verifiedAt: 'x', lastError: 'https_failed' })]));
    expect(t.add).toEqual([waiting]);
    expect(t.drop).toEqual([removed]);
  });

  it('Dokploy mode: only removals still waiting for Dokploy are listed', () => {
    const stuck = row({ status: 'removed', inDokploy: true });
    expect(todo(view('dokploy', [row({ status: 'removed' }), stuck, row({ status: 'cert_pending', verifiedAt: 'x' })]))).toEqual({ add: [], drop: [stuck] });
  });
});
