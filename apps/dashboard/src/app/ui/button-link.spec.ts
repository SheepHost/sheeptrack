import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, RouterLink, provideRouter } from '@angular/router';
import { Button } from './button';

@Component({ imports: [Button, RouterLink], template: `<a st-button routerLink="/next" [loading]="loading()">Go</a>` })
class Host { loading = signal(false); }

describe('Button as a routerLink', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'next', children: [] }, { path: '', children: [] }])] }));

  async function click(loading: boolean) {
    const f = TestBed.createComponent(Host); f.componentInstance.loading.set(loading); f.detectChanges();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/');
    (f.nativeElement.querySelector('a') as HTMLElement).click();
    await f.whenStable();
    return router.url;
  }

  it('navigates when idle', async () => expect(await click(false)).toBe('/next'));
  it('does not navigate while loading', async () => expect(await click(true)).toBe('/'));

  it('does not block the pointer while loading (the click would fall through to the element underneath)', () => {
    const f = TestBed.createComponent(Host); f.componentInstance.loading.set(true); f.detectChanges();
    const a = f.nativeElement.querySelector('a') as HTMLElement;
    expect(getComputedStyle(a).pointerEvents).not.toBe('none');
  });
});
