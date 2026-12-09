import { DestroyRef, Injectable, inject } from '@angular/core';
import { CanDeactivateFn } from '@angular/router';
import { I18n } from './i18n';

/** Forms with edits not saved yet. A route guard asks before leaving, and the browser asks before the tab closes. */
@Injectable({ providedIn: 'root' })
export class UnsavedChanges {
  private readonly sources = new Set<() => boolean>();

  /** Adds a form; returns the function that removes it. */
  register(dirty: () => boolean): () => void {
    this.sources.add(dirty);
    return () => this.sources.delete(dirty);
  }

  any(): boolean {
    for (const d of this.sources) if (d()) return true;
    return false;
  }
}

/**
 * Call once from a component's constructor with a function that says whether the form has unsaved edits.
 * It is evaluated when navigation or unload happens, so it must read the current state, not a cached value.
 */
export function warnOnUnsaved(dirty: () => boolean): void {
  const store = inject(UnsavedChanges);
  const off = store.register(dirty);
  const beforeUnload = (e: BeforeUnloadEvent): void => { if (dirty()) e.preventDefault(); };
  window.addEventListener('beforeunload', beforeUnload);
  inject(DestroyRef).onDestroy(() => { off(); window.removeEventListener('beforeunload', beforeUnload); });
}

/** `canDeactivate` guard: asks for confirmation when a registered form has unsaved edits. */
export const unsavedGuard: CanDeactivateFn<unknown> = () => {
  if (!inject(UnsavedChanges).any()) return true;
  return confirm(inject(I18n).t('unsaved.confirm'));
};
