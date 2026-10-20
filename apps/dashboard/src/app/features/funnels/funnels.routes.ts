import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./funnels.page').then((m) => m.FunnelsPage) }] satisfies Routes;
