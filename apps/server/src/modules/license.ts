import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { isModuleKey, type ModuleKey } from './keys.js';

/**
 * Self-hosted licence key: `STL1.<payload>.<signature>`, both base64url. The payload is JSON, the signature is Ed25519 over the
 * exact text `STL1.<payload>` (the bytes received, never a re-serialised object). Checked offline against the public key below;
 * the private key never enters this repository (ee/tools/ signs with a key file kept elsewhere).
 */
export const LICENSE_PREFIX = 'STL1';
/** Raw Ed25519 public key (32 bytes, base64url) of the licence signing key. */
export const LICENSE_PUBLIC_KEY = 'CWA890AcRqV0qplRmDNV3wCVoEY5F9-M6TxfazySNJI';
/** After `exp` the modules keep working this long (renewal slack), with a warning in the logs. */
export const GRACE_DAYS = 14;
/** A licence issued in the future by more than this is refused: the instance clock is wrong, or the key is not what it claims. */
export const CLOCK_TOLERANCE_MS = 24 * 3600_000;
const MAX_TOKEN_CHARS = 4096;

export interface LicenseClaims {
  v: 1;
  /** Who the licence was sold to. */
  lic: string;
  /** Host name of the instance (PUBLIC_URL host), or `*` for any. */
  inst: string;
  mods: string[];
  /** Issued at, exp: unix seconds. */
  iat: number;
  exp: number;
}

export type LicenseRejection = 'malformed' | 'unsupported_version' | 'bad_signature' | 'wrong_instance';
export type ParsedLicense = { ok: true; claims: LicenseClaims } | { ok: false; reason: LicenseRejection };
export type LicenseTiming = 'not_yet_valid' | 'active' | 'grace' | 'expired';

const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** KeyObject from the raw 32-byte base64url form (or an existing KeyObject). */
export function publicKeyFrom(raw: string | KeyObject): KeyObject {
  if (typeof raw !== 'string') return raw;
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.length !== 32) throw new Error('Ed25519 public key must be 32 bytes (base64url)');
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, bytes]), format: 'der', type: 'spki' });
}

const B64URL = /^[A-Za-z0-9_-]+$/;

/** Signature, version and instance. Time is judged apart (`licenseTiming`), on every check. */
export function parseLicense(token: string, opts: { publicKey?: string | KeyObject; instance: string }): ParsedLicense {
  // A key pasted into an .env file or a dashboard often arrives wrapped or padded: whitespace is never part of it.
  const clean = token.replace(/\s+/g, '');
  const parts = clean.split('.');
  if (clean.length > MAX_TOKEN_CHARS || parts.length !== 3 || parts[0] !== LICENSE_PREFIX) return { ok: false, reason: 'malformed' };
  const [, payload, sig] = parts;
  if (!B64URL.test(payload) || !B64URL.test(sig)) return { ok: false, reason: 'malformed' };
  const signature = Buffer.from(sig, 'base64url');
  if (signature.length !== 64) return { ok: false, reason: 'malformed' };
  let good: boolean;
  try {
    good = verify(null, Buffer.from(`${LICENSE_PREFIX}.${payload}`, 'ascii'), publicKeyFrom(opts.publicKey ?? LICENSE_PUBLIC_KEY), signature);
  } catch { good = false; }
  if (!good) return { ok: false, reason: 'bad_signature' };

  let claims: unknown;
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return { ok: false, reason: 'malformed' }; }
  const c = claims as Partial<LicenseClaims> | null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { ok: false, reason: 'malformed' };
  if (c.v !== 1) return { ok: false, reason: 'unsupported_version' };
  const int = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  if (typeof c.lic !== 'string' || typeof c.inst !== 'string' || !Array.isArray(c.mods) || !c.mods.every((m) => typeof m === 'string') || !int(c.iat) || !int(c.exp) || c.exp <= c.iat) {
    return { ok: false, reason: 'malformed' };
  }
  const inst = c.inst.trim().toLowerCase();
  if (!inst || (inst !== '*' && inst !== opts.instance.trim().toLowerCase())) return { ok: false, reason: 'wrong_instance' };
  return { ok: true, claims: { v: 1, lic: c.lic, inst, mods: c.mods, iat: c.iat, exp: c.exp } };
}

/**
 * Where a parsed licence stands at `now`. Exact edges: active while now < exp, grace while now < exp + grace, expired from there.
 * An `iat` more than a day ahead of the clock (clock set back, or a key from the future) is not valid yet.
 */
export function licenseTiming(c: Pick<LicenseClaims, 'iat' | 'exp'>, now: Date): LicenseTiming {
  const t = now.getTime();
  if (c.iat * 1000 - CLOCK_TOLERANCE_MS > t) return 'not_yet_valid';
  if (t < c.exp * 1000) return 'active';
  if (t < graceEnd(c)) return 'grace';
  return 'expired';
}

export const graceEnd = (c: Pick<LicenseClaims, 'exp'>): number => c.exp * 1000 + GRACE_DAYS * 86_400_000;

/** Modules of a licence this server knows; the others (a newer key on an older server) are reported, never granted. */
export function splitModules(mods: readonly string[]): { known: ModuleKey[]; unknown: string[] } {
  const known: ModuleKey[] = [];
  const unknown: string[] = [];
  for (const m of new Set(mods)) (isModuleKey(m) ? known : unknown).push(m as never);
  return { known, unknown };
}
