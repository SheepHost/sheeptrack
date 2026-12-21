import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { Toasts } from '../../ui';
import { S3ExportView } from './organization.api';
import { OrganizationS3Export, s3ReasonKey, s3SaveErrorKey } from './organization-s3-export';

describe('s3SaveErrorKey', () => {
  it('names the refused field, a missing module, or falls back', () => {
    expect(s3SaveErrorKey(new HttpErrorResponse({ status: 400, error: { reason: 'invalid', field: 'endpoint' } }))).toBe('org.s3.invalid.endpoint');
    expect(s3SaveErrorKey(new HttpErrorResponse({ status: 400, error: { reason: 'invalid', field: 'accessKeyId' } }))).toBe('org.s3.invalid.accessKeyId');
    expect(s3SaveErrorKey(new HttpErrorResponse({ status: 400, error: { reason: 'invalid', field: 'unknown' } }))).toBe('org.s3.saveFailed');
    expect(s3SaveErrorKey(new HttpErrorResponse({ status: 400, error: { reason: 'credentials_required', field: 'accessKeyId' } }))).toBe('org.s3.invalid.credentialsRequired');
    expect(s3SaveErrorKey(new HttpErrorResponse({ status: 400, error: { message: 'validation' } }))).toBe('org.s3.saveFailed');
    expect(s3SaveErrorKey(new HttpErrorResponse({ status: 402, error: { error: 'module_required' } }))).toBe('org.s3.locked');
    expect(s3SaveErrorKey(new HttpErrorResponse({ status: 500 }))).toBe('org.s3.saveFailed');
    expect(s3SaveErrorKey(new Error('x'))).toBe('org.s3.saveFailed');
  });
});

describe('s3ReasonKey', () => {
  it('maps the server reason codes and never shows an unknown one', () => {
    for (const r of ['endpoint_rejected', 'unreachable', 'access_denied', 'invalid_credentials', 'no_such_bucket', 'module_required', 'invalid', 'credentials_required']) expect(s3ReasonKey(r)).toBe('org.s3.reason.' + r);
    expect(s3ReasonKey('failed')).toBe('org.s3.reason.failed');
    expect(s3ReasonKey('ECONNREFUSED 10.0.0.1')).toBe('org.s3.reason.failed');
    expect(s3ReasonKey(null)).toBe('org.s3.reason.failed');
    expect(s3ReasonKey(undefined)).toBe('org.s3.reason.failed');
  });
});

/** Lets the component's promise chains run: the HTTP flush resolves a firstValueFrom, which resolves the awaiting load(). */
const settle = async (f: { whenStable(): Promise<unknown> }) => { await f.whenStable(); await new Promise<void>((r) => setTimeout(r, 0)); };
const view = (over: Partial<S3ExportView> = {}): S3ExportView => ({ configured: false, ...over });
const modules = (s3_export: boolean) => ({ modules: { s3_export }, license: null });

describe('OrganizationS3Export', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(OrganizationS3Export);
    const http = TestBed.inject(HttpTestingController);
    const c = f.componentInstance as any;
    const select = (id: string) => { f.componentRef.setInput('orgId', id); f.detectChanges(); };
    return { f, http, c, select };
  }

  it('ignores the settings of an organization no longer selected', async () => {
    const { f, http, c, select } = setup();
    select('a');
    http.expectOne('/api/v1/organizations/a/modules').flush(modules(true));
    await settle(f);
    select('b');
    http.expectOne('/api/v1/organizations/a/s3-export').flush(view({ configured: true, bucket: 'A', region: 'r' }));
    await settle(f);
    http.expectOne('/api/v1/organizations/b/modules').flush(modules(true));
    http.expectOne('/api/v1/organizations/b/s3-export').flush(view({ configured: true, bucket: 'B', region: 'r' }));
    await settle(f);
    expect(c.state()?.bucket).toBe('B');
    expect(c.bucket()).toBe('B');
    expect(c.failed()).toBe(false);
  });

  it('shows the premium card, not an error, when the routes do not exist (community build)', async () => {
    const { f, http, c, select } = setup();
    select('a');
    http.expectOne('/api/v1/organizations/a/modules').flush(modules(false));
    http.expectOne('/api/v1/organizations/a/s3-export').flush({ message: 'Not Found' }, { status: 404, statusText: 'Not Found' });
    await settle(f);
    expect(c.failed()).toBe(false);
    expect(c.hasModule()).toBe(false);
    expect(c.state()).toEqual({ configured: false });
  });

  it('keeps the module flag false and still loads the settings of an organization that lost the module', async () => {
    const { f, http, c, select } = setup();
    select('a');
    http.expectOne('/api/v1/organizations/a/modules').flush(modules(false));
    http.expectOne('/api/v1/organizations/a/s3-export').flush(view({ configured: true, bucket: 'B', region: 'r', lastError: 'module_required' }));
    await settle(f);
    expect(c.hasModule()).toBe(false);
    expect(c.state().configured).toBe(true);
  });

  it('a settings failure with the module available is an error state', async () => {
    const { f, http, c, select } = setup();
    select('a');
    http.expectOne('/api/v1/organizations/a/modules').flush(modules(true));
    http.expectOne('/api/v1/organizations/a/s3-export').flush({}, { status: 500, statusText: 'x' });
    await settle(f);
    expect(c.failed()).toBe(true);
  });

  it('the first save needs both keys; a later one needs neither or both', () => {
    const { c } = setup();
    c.region.set('r'); c.bucket.set('b');
    const cfg = { configured: true as const, endpoint: null, region: 'r', bucket: 'b' };
    expect(c.canSubmit({ configured: false })).toBe(false);
    c.accessKeyId.set('id');
    expect(c.canSubmit({ configured: false })).toBe(false);
    c.secretAccessKey.set('s');
    expect(c.canSubmit({ configured: false })).toBe(true);
    c.accessKeyId.set('');
    expect(c.canSubmit(cfg)).toBe(false); // a secret alone
    c.secretAccessKey.set('');
    expect(c.canSubmit(cfg)).toBe(true);
    c.bucket.set(' ');
    expect(c.canSubmit(cfg)).toBe(false);
  });

  it('a changed endpoint, region or bucket needs both keys again; changing it back drops the requirement', () => {
    const { c } = setup();
    const cfg = { configured: true as const, endpoint: 'https://s3.example.com', region: 'eu-west-1', bucket: 'b-one' };
    c.endpoint.set(cfg.endpoint); c.region.set(cfg.region); c.bucket.set(cfg.bucket);
    expect(c.destinationChanged(cfg)).toBe(false);
    expect(c.canSubmit(cfg)).toBe(true);
    for (const [signal, other, back] of [[c.endpoint, 'https://evil.example.com', cfg.endpoint], [c.endpoint, '', cfg.endpoint], [c.region, 'eu-west-2', cfg.region], [c.bucket, 'b-two', cfg.bucket]] as const) {
      signal.set(other);
      expect(c.destinationChanged(cfg)).toBe(true);
      expect(c.canSubmit(cfg)).toBe(false); // no keys
      c.accessKeyId.set('id');
      expect(c.canSubmit(cfg)).toBe(false); // key without secret
      c.secretAccessKey.set('s');
      expect(c.canSubmit(cfg)).toBe(true);
      c.accessKeyId.set(''); c.secretAccessKey.set('');
      signal.set(back);
      expect(c.destinationChanged(cfg)).toBe(false);
      expect(c.canSubmit(cfg)).toBe(true);
    }
    expect(c.destinationChanged({ configured: false })).toBe(false);
  });

  it('says when a run started by hand had no finished day to export, and stays quiet when it exported one', async () => {
    const { f, http, c, select } = setup();
    const show = vi.spyOn(TestBed.inject(Toasts), 'show');
    select('a');
    http.expectOne('/api/v1/organizations/a/modules').flush(modules(true));
    http.expectOne('/api/v1/organizations/a/s3-export').flush(view({ configured: true, enabled: true, lastRunAt: null }));
    await settle(f);
    const run = async (after: Partial<S3ExportView>) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const done = c.run();
        http.expectOne('/api/v1/organizations/a/s3-export/run').flush({ started: true });
        await vi.advanceTimersByTimeAsync(0);
        http.expectOne('/api/v1/organizations/a/s3-export').flush(view({ configured: true, enabled: true, ...after }));
        await done;
        await vi.advanceTimersByTimeAsync(2000);
        http.expectOne('/api/v1/organizations/a/s3-export').flush(view({ configured: true, enabled: true, ...after }));
        await vi.advanceTimersByTimeAsync(0);
      } finally { vi.useRealTimers(); }
    };
    await run({ lastRunAt: null });
    expect(show).toHaveBeenCalledTimes(1);
    await run({ lastRunAt: '2026-12-08T03:00:00Z', cursorDate: '2026-12-07' });
    expect(show).toHaveBeenCalledTimes(1);
  });

  it('drops the key drafts on an organization switch', async () => {
    const { f, http, c, select } = setup();
    select('a');
    c.accessKeyId.set('id'); c.secretAccessKey.set('secret');
    http.expectOne('/api/v1/organizations/a/modules').flush(modules(true));
    select('b');
    expect(c.secretAccessKey()).toBe('');
    expect(c.accessKeyId()).toBe('');
    await settle(f);
  });
});
