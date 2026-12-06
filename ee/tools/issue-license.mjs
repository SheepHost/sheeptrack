#!/usr/bin/env node
// Issues a self-hosted licence key. Not part of the public repository (ee/).
//
//   node ee/tools/issue-license.mjs --key ~/.config/sheeptrack/license-signing-key.pem \
//        --licensee "Acme SAS" --instance analytics.acme.com --modules sso,ai_replay --days 365
//   node ee/tools/issue-license.mjs --gen-key ./my-signing-key.pem      (new key pair; prints the public key to embed)
//
// Options: --exp 2027-12-31 (instead of --days), --allow-unknown (module keys a newer server knows), --key falls back to
// $SHEEPTRACK_LICENSE_SIGNING_KEY. A test key (--test) is signed with a throw-away key pair and printed with its public key:
// use it with a server whose public key you control, never in production.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { daysFromNow, generateSigningKey, signLicense } from './license-lib.mjs';

const die = (m) => { console.error(`error: ${m}`); process.exit(1); };

let v;
try {
  ({ values: v } = parseArgs({
  options: { key: { type: 'string' }, licensee: { type: 'string' }, instance: { type: 'string' }, modules: { type: 'string' }, days: { type: 'string' }, exp: { type: 'string' }, 'allow-unknown': { type: 'boolean' }, 'gen-key': { type: 'string' }, test: { type: 'boolean' } },
  }));
} catch (e) {
  die(`${e.message.split('\n')[0]} (a negative value is written --days=-3)`);
}

try {
  if (v['gen-key']) {
    const { privatePem, publicRaw } = generateSigningKey();
    writeFileSync(v['gen-key'], privatePem, { mode: 0o600, flag: 'wx' });
    console.log(`Private key written to ${v['gen-key']} (keep it out of any repository).\nPublic key to put in LICENSE_PUBLIC_KEY (apps/server/src/modules/license.ts):\n${publicRaw}`);
    process.exit(0);
  }
  let privateKey;
  let publicRaw;
  if (v.test) {
    const k = generateSigningKey();
    privateKey = k.privatePem;
    publicRaw = k.publicRaw;
  } else {
    const path = v.key ?? process.env.SHEEPTRACK_LICENSE_SIGNING_KEY;
    if (!path) die('--key <private key file> is required (or SHEEPTRACK_LICENSE_SIGNING_KEY)');
    privateKey = readFileSync(path, 'utf8');
  }
  if (v.days && v.exp) die('use --days or --exp, not both');
  if (v.days !== undefined && !(Number(v.days) > 0)) die('--days must be a positive number');
  const exp = v.exp ? new Date(v.exp) : daysFromNow(Number(v.days ?? 365));
  const key = signLicense({
    privateKey, licensee: v.licensee, instance: v.instance, modules: (v.modules ?? '').split(',').map((m) => m.trim()).filter(Boolean), exp, allowUnknown: v['allow-unknown'],
  });
  console.log(key);
  if (publicRaw) console.error(`test public key: ${publicRaw}`);
} catch (e) {
  die(e.message);
}
