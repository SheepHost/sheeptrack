import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, expect, it, vi } from 'vitest';
import { I18n } from '../../core/i18n';
import { GuidePage } from './guide.page';
import { HelpCatalog } from './help.catalog';

describe('GuidePage pager', () => {
  it('keeps the neighbours it already knows on screen while those of the next guide load', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'help/:slug', component: GuidePage }])] });
    await TestBed.inject(I18n).ready;
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/help/prise-en-main');
    const el: HTMLElement = harness.routeNativeElement as HTMLElement;
    const pager = () => el.querySelector('nav.pager');
    await vi.waitFor(() => { harness.detectChanges(); expect(pager()?.querySelector('a[rel=next]')).toBeTruthy(); }, { timeout: 15_000 });
    expect(pager()).toBeTruthy(); expect(pager()!.querySelector('a[rel=prev]')).toBeNull(); // first guide of its category

    // The neighbours of the next guide never load (pending forever): `prise-en-main`, which we just left, must still be offered as "previous".
    const catalog = TestBed.inject(HelpCatalog);
    vi.spyOn(catalog, 'load').mockImplementation(() => new Promise(() => undefined));
    await harness.navigateByUrl('/help/concepts');
    await vi.waitFor(() => { harness.detectChanges(); expect(el.querySelector('h1')?.textContent).toBeTruthy(); expect(el.querySelector('a[rel=prev]')).not.toBeNull(); }, { timeout: 15_000 });
    expect(el.querySelector('a[rel=prev]')?.getAttribute('href')).toContain('/help/prise-en-main');
  }, 30_000);

  it('shows the banner of failed neighbours with a retry, using the real template', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'help/:slug', component: GuidePage }])] });
    const i18n = TestBed.inject(I18n);
    await i18n.ready;
    const catalog = TestBed.inject(HelpCatalog);
    const real = catalog.load.bind(catalog);
    let healthy = false;
    vi.spyOn(catalog, 'load').mockImplementation((slugs, lang) => (healthy ? real(slugs, lang) : Promise.resolve({ guides: [], failed: [...slugs] })));
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/help/concepts');
    const el: HTMLElement = harness.routeNativeElement as HTMLElement;
    await vi.waitFor(() => { harness.detectChanges(); expect(el.querySelector('.partial[role=alert]')).not.toBeNull(); }, { timeout: 15_000 });
    expect(el.querySelector('.partial span')?.textContent).toBe(i18n.t('help.linksFailed'));
    healthy = true;
    el.querySelector<HTMLButtonElement>('.partial button')!.click();
    await vi.waitFor(() => { harness.detectChanges(); expect(el.querySelector('.partial')).toBeNull(); expect(el.querySelector('a[rel=prev]')).not.toBeNull(); }, { timeout: 15_000 });
  }, 30_000);
});
