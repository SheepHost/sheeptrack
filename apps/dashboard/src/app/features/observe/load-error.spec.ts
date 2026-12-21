import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { I18n } from '../../core/i18n';
import { LoadError } from './load-error';

describe('st-load-error', () => {
  const render = (error: unknown) => {
    const f = TestBed.createComponent(LoadError);
    f.componentRef.setInput('error', error);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    return { text: el.textContent ?? '', retry: !!el.querySelector('button') };
  };
  it('an unknown or deleted item: says so, without a retry that could never work', () => {
    const t = TestBed.inject(I18n).t;
    for (const e of [new HttpErrorResponse({ status: 404 }), { cause: { status: 400 } }]) expect(render(e)).toEqual({ text: t('observe.gone'), retry: false });
  });
  it('any other failure: the generic text and a retry', () => {
    const t = TestBed.inject(I18n).t;
    for (const e of [undefined, new HttpErrorResponse({ status: 500 }), new HttpErrorResponse({ status: 0 })]) {
      const r = render(e);
      expect(r.text).toContain(t('observe.error'));
      expect(r.retry).toBe(true);
    }
  });
});
