import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { I18n } from '../../core/i18n';
import { GUIDE_SLUGS } from './guide.model';
import { HelpIndexPage } from './help-index.page';

describe('HelpIndexPage', () => {
  it('lists every guide by category, then filters them with the search box', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(HelpIndexPage);
    const el: HTMLElement = f.nativeElement;
    f.detectChanges();
    await vi.waitFor(() => { f.detectChanges(); expect(el.querySelectorAll('a.card')).toHaveLength(GUIDE_SLUGS.length); });
    expect(el.querySelectorAll('section h2')).toHaveLength(7);

    const input = el.querySelector<HTMLInputElement>('input[type=search]')!;
    input.value = 'zzzz-no-such-word';
    input.dispatchEvent(new Event('input'));
    f.detectChanges();
    expect(el.querySelectorAll('a.card')).toHaveLength(0);
    expect(el.querySelector('[role=status]')?.textContent).toMatch(/0/);
  });
});
