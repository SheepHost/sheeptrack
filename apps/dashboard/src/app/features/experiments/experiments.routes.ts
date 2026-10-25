import { Routes } from '@angular/router';

export default [
  { path: '', loadComponent: () => import('./experiments.page').then((m) => m.ExperimentsPage) },
  { path: ':id', loadComponent: () => import('./experiment.page').then((m) => m.ExperimentPage) },
] satisfies Routes;
