import { defineConfig, devices } from '@playwright/test';
import { LIVE } from './e2e-live/env';

/**
 * Browser tests against a real SheepTrack server, Postgres, Mailpit (e-mails) and dex (OIDC): sign-up, e-mail verification, TOTP,
 * invitations, SSO. The regular suite (playwright.config.ts) mocks the API instead.
 *
 * Needs the dev stack and a built repo:  pnpm --filter @sheeptrack/server db:up && pnpm -r build
 * Run:                                   pnpm --filter @sheeptrack/dashboard test:e2e:live
 * The config starts two servers from apps/server/dist (they read apps/server/.env for the database and secrets):
 * one that requires e-mail verification and one that does not.
 */
const server = (port: number, verify: boolean) => ({
  command: 'node --env-file-if-exists=.env dist/main.js',
  cwd: '../server',
  url: `http://localhost:${port}/api/v1/auth/config`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    PORT: String(port),
    PUBLIC_URL: `http://localhost:${port}`,
    TENANCY_MODE: 'multi',
    SIGNUP_ENABLED: 'true',
    SIGNUP_RATE_PER_HOUR: '10000',
    REQUIRE_EMAIL_VERIFICATION: String(verify),
    SMTP_URL: LIVE.smtpUrl,
    SMTP_FROM: 'SheepTrack <no-reply@localhost>',
    OIDC_ISSUER: LIVE.oidcIssuer,
    OIDC_CLIENT_ID: 'sheeptrack-dev',
    OIDC_CLIENT_SECRET: 'sheeptrack-dev-secret',
    OPERATOR_EMAILS: '',
  },
});

export default defineConfig({
  testDir: './e2e-live',
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  timeout: 90_000,
  use: { locale: 'en-US', trace: 'retain-on-failure' },
  webServer: [server(LIVE.verifyPort, true), server(LIVE.openPort, false)],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
