import { Routes } from '@angular/router';

export default [{ path: '', loadComponent: () => import('./dev-kit.page').then((m) => m.DevKitPage) }] satisfies Routes;
