import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners } from '@angular/core';
import { TitleStrategy, provideRouter, withComponentInputBinding, withNavigationErrorHandler } from '@angular/router';
import { apiInterceptor } from './core/api';
import { I18n } from './core/i18n';
import { PageLoad } from './core/page-load';
import { AppTitleStrategy } from './core/title';
import { routes } from './app.routes';

// Zoneless by default (no zone.js). The page entry animation lives in motion.css.
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideAppInitializer(() => inject(I18n).ready),
    provideHttpClient(withFetch(), withInterceptors([apiInterceptor])),
    provideRouter(routes, withComponentInputBinding(), withNavigationErrorHandler((e) => inject(PageLoad).handle(e))),
    { provide: TitleStrategy, useExisting: AppTitleStrategy },
  ],
};
