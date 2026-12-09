import { Routes } from '@angular/router';
import { unsavedGuard } from '../../core/unsaved';

export default [
  { path: '', loadComponent: () => import('./flags.page').then((m) => m.FlagsPage) },
  { path: ':id', canDeactivate: [unsavedGuard], loadComponent: () => import('./flag-editor.page').then((m) => m.FlagEditorPage) },
] satisfies Routes;
