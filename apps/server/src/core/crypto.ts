import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config.js';

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

const TAG_LENGTH = 16; // GCM default; pinned so a truncated tag is never accepted

const key = () => createHash('sha256').update(config.encryptionKey).digest();

/** AES-256-GCM, output "iv.tag.ciphertext" in base64url (TOTP and SSO secrets at rest, SEC-20). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function decrypt(token: string): string {
  const [iv, tag, data] = token.split('.').map((s) => Buffer.from(s, 'base64url'));
  if (!iv || !tag || !data || tag.length !== TAG_LENGTH) throw new Error('Invalid encrypted payload');
  const d = createDecipheriv('aes-256-gcm', key(), iv, { authTagLength: TAG_LENGTH });
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}
