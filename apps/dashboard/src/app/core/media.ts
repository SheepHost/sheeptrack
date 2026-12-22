import { DestroyRef, Signal, inject, signal } from '@angular/core';

/** Whether a media query matches now, kept up to date while the component lives. False where there is no matchMedia (unit tests). */
export function mediaQuery(query: string): Signal<boolean> {
  if (typeof matchMedia !== 'function') return signal(false).asReadonly();
  const mq = matchMedia(query), s = signal(mq.matches), on = () => s.set(mq.matches);
  mq.addEventListener('change', on);
  inject(DestroyRef).onDestroy(() => mq.removeEventListener('change', on));
  return s.asReadonly();
}
