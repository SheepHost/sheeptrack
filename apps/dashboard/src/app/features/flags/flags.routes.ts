import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./flags.page').then((m) => m.FlagsPage) }] satisfies Routes;
