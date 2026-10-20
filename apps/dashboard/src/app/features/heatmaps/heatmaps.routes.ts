import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./heatmaps.page').then((m) => m.HeatmapsPage) }] satisfies Routes;
