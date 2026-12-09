/** Where the live suite finds its services (the dev compose defaults; override with the environment). */
export const LIVE = {
  /** Server that requires e-mail verification before the first login. */
  verifyPort: 3101,
  /** Server that does not. */
  openPort: 3102,
  smtpUrl: process.env['E2E_SMTP_URL'] ?? 'smtp://localhost:1025',
  mailpitUrl: process.env['E2E_MAILPIT_URL'] ?? 'http://localhost:8025',
  oidcIssuer: process.env['E2E_OIDC_ISSUER'] ?? 'http://localhost:5556/dex',
};
export const VERIFY_URL = `http://localhost:${LIVE.verifyPort}`;
export const OPEN_URL = `http://localhost:${LIVE.openPort}`;
