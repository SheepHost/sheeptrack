// Signing side of the self-hosted licence (format and checks: apps/server/src/modules/license.ts).
// Never run on a customer's machine; the private key stays with the publisher.
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';

export const PREFIX = 'STL1';
export const MODULE_KEYS = [
  'ai_replay',
  'extended_replay',
  's3_export',
  'sso',
  'audit_log_advanced',
  'alerts',
  'scheduled_reports',
  'custom_domain',
  'custom_roles',
  'scim',
  'live_replay',
];
const DAY = 86_400;

/** Builds and signs a key. `now`/`exp` are Date; modules are checked against the server's list unless `allowUnknown`. */
export function signLicense({ privateKey, licensee, instance, modules, exp, iat = new Date(), allowUnknown = false }) {
  if (!licensee?.trim()) throw new Error('licensee is required');
  if (!instance?.trim()) throw new Error('instance is required: a host name (analytics.acme.com) or * for any');
  if (instance !== '*' && !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(instance)) {
    throw new Error(`instance must be a bare host name or *, got "${instance}"`);
  }
  if (!modules?.length) throw new Error('at least one module is required');
  const unknown = modules.filter((m) => !MODULE_KEYS.includes(m));
  if (unknown.length && !allowUnknown) throw new Error(`unknown module(s): ${unknown.join(', ')} (known: ${MODULE_KEYS.join(', ')})`);
  if (!(exp instanceof Date) || Number.isNaN(+exp)) throw new Error('exp must be a valid date');
  const claims = { v: 1, lic: licensee.trim(), inst: instance.toLowerCase(), mods: [...new Set(modules)], iat: Math.floor(+iat / 1000), exp: Math.floor(+exp / 1000) };
  if (claims.exp <= claims.iat) throw new Error('the expiry must be after the issue date');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const key = typeof privateKey === 'string' ? createPrivateKey(privateKey) : privateKey;
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the signing key must be Ed25519');
  const sig = sign(null, Buffer.from(`${PREFIX}.${payload}`, 'ascii'), key).toString('base64url');
  return `${PREFIX}.${payload}.${sig}`;
}

/** New signing key: PEM for the publisher's vault, raw base64url public key for apps/server/src/modules/license.ts. */
export function generateSigningKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return { privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' }), publicRaw: der.subarray(der.length - 32).toString('base64url') };
}

export const daysFromNow = (days, now = new Date()) => new Date(+now + days * DAY * 1000);
