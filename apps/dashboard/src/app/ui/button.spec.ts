import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Button } from './button';

@Component({
  imports: [Button],
  template: `
    <form (submit)="$event.preventDefault(); submitted = submitted + 1">
      <button id="submit" st-button type="submit" [loading]="loading()" (click)="clicked = clicked + 1">Go</button>
      <button id="dis" st-button type="button" [loading]="loading()" [disabled]="disabled()" (click)="clicked = clicked + 1">Dis</button>
      <a id="link" st-button href="#x" [loading]="loading()" (click)="clicked = clicked + 1">Link</a>
    </form>`,
})
class Host { loading = signal(false); disabled = signal(false); clicked = 0; submitted = 0; }

describe('Button loading', () => {
  function setup() {
    const f = TestBed.createComponent(Host); f.detectChanges();
    const q = (id: string) => f.nativeElement.querySelector(`#${id}`) as HTMLElement;
    return { f, h: f.componentInstance, submit: q('submit'), dis: q('dis'), link: q('link') };
  }

  it('when idle, the parent click and the form submit go through', () => {
    const { h, submit } = setup();
    submit.click();
    expect(h.clicked).toBe(1);
    expect(h.submitted).toBe(1);
    expect(submit.getAttribute('aria-disabled')).toBeNull();
  });

  it('while loading, neither the parent (click) nor the implicit form submission is triggered, and the button says so', () => {
    const { f, h, submit } = setup();
    h.loading.set(true); f.detectChanges();
    submit.click();
    submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); // what Enter / Space produce on a native button
    expect(h.clicked).toBe(0);
    expect(h.submitted).toBe(0);
    expect(submit.getAttribute('aria-disabled')).toBe('true');
    expect(submit.getAttribute('aria-busy')).toBe('true');
    h.loading.set(false); f.detectChanges();
    submit.click();
    expect(h.clicked).toBe(1);
    expect(h.submitted).toBe(1);
    expect(submit.getAttribute('aria-disabled')).toBeNull();
  });

  it('a link in the loading state does not navigate', () => {
    const { f, h, link } = setup();
    h.loading.set(true); f.detectChanges();
    const e = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(h.clicked).toBe(0);
  });

  it('a consumer-bound [disabled] is left alone, loading or not', () => {
    const { f, h, dis } = setup();
    h.disabled.set(true); f.detectChanges();
    expect(dis.hasAttribute('disabled')).toBe(true);
    h.loading.set(true); f.detectChanges();
    expect(dis.hasAttribute('disabled')).toBe(true);
    h.loading.set(false); h.disabled.set(false); f.detectChanges();
    expect(dis.hasAttribute('disabled')).toBe(false);
    dis.click();
    expect(h.clicked).toBe(1);
  });
});
