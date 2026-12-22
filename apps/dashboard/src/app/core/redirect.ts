/**
 * Post-login target: a path of this app, or `/`. `//host`, `/\\host` (browsers read both as another site), schemes, backslashes, spaces and
 * control characters are refused. Same rule as `safePath` on the server, which checks it again for SSO.
 */
export const safeRedirect = (r: unknown): string => (typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') && !/[\\\x00-\x20\x7f]/.test(r) ? r : '/');
