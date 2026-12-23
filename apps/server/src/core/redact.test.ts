import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Writable } from 'node:stream';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import pino from 'pino';
import { pinoHttp } from 'pino-http';
import express from 'express';
import { errMessage, logSerializers, MAX_LOG_STRING, redactLogArgs, maskEmail, redactLogValue, redactPath, redactText } from './redact.js';
import { BASE_CSP, HSTS, PERMISSIONS_POLICY, securityHeaders } from './security-headers.js';

// A fake token ({"alg":"HS256"}.{"sub":"123"}.signature), joined at runtime so secret scanners do not flag the test.
const JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjMifQ', 'c2lnbmF0dXJl'].join('.');
const TOKEN = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWo'; // 43 chars, like randomToken(32)

test('redactText: emails', () => {
  assert.equal(redactText('no user for alice.b+x@mail.example.co.uk found'), 'no user for [email] found');
  assert.equal(redactText('a@b.io, c@d.io'), '[email], [email]');
  assert.equal(redactText('unique constraint on (email)=(bob@x.fr)'), 'unique constraint on (email)=([email])');
  assert.equal(redactText('user@localhost'), 'user@localhost', 'no dot in the host: not an address');
});

test('redactText: JWT, bearer, keys', () => {
  assert.equal(redactText(`token ${JWT} bad`), 'token [jwt] bad');
  assert.equal(redactText('Authorization: Bearer abc.def-ghi'), 'Authorization: Bearer [redacted]');
  assert.equal(redactText('key sk_' + TOKEN + ' revoked'), 'key [key] revoked');
  assert.equal(redactText('public pk_abcdefgh1234'), 'public [key]');
  assert.equal(redactText('sk_short'), 'sk_short', 'too short to be a key: left alone');
});

test('redactText: secrets in query strings', () => {
  assert.equal(redactText('GET /login/reset-password?token=abc123&lang=fr'), 'GET /login/reset-password?token=[redacted]&lang=fr');
  assert.equal(redactText('/cb?code=XYZ&state=S1#frag'), '/cb?code=[redacted]&state=[redacted]#frag');
  assert.equal(redactText('/x?Token=A'), '/x?Token=[redacted]', 'case-insensitive');
  assert.equal(redactText('/x?page=2'), '/x?page=2', 'other parameters stay');
  assert.equal(redactText('/x?token='), '/x?token=[redacted]', 'empty value');
});

test('redactText: IP addresses', () => {
  assert.equal(redactText('from 203.0.113.7 now'), 'from [ip] now');
  assert.equal(redactText('from 255.255.255.255'), 'from [ip]');
  assert.equal(redactText('version 1.2.3'), 'version 1.2.3');
  assert.equal(redactText('2001:db8:85a3:0:0:8a2e:370:7334 x'), '[ip] x');
  assert.equal(redactText('peer 2001:db8::1 x'), 'peer [ip] x');
  assert.equal(redactText('peer ::1'), 'peer [ip]');
  assert.equal(redactText('::ffff:203.0.113.7'), '[ip]');
  assert.equal(redactText('at 12:30:45 today'), 'at 12:30:45 today', 'a clock time is not an address');
});

test('redactText: random tokens, but not ids that help debugging', () => {
  assert.equal(redactText(`reset ${TOKEN} used`), 'reset [token] used');
  assert.equal(redactText('hash ' + 'a'.repeat(64)), 'hash [token]');
  assert.equal(redactText('hash ' + 'a'.repeat(31)), 'hash ' + 'a'.repeat(31), 'one under the hex limit');
  const uuid = '3f2b8c1e-9a47-4d65-8b21-0c5e7a9d1f34';
  assert.equal(redactText(`project ${uuid}`), `project ${uuid}`);
  assert.equal(redactText('replay chunk org/proj/sess/0001.json.gz'), 'replay chunk org/proj/sess/0001.json.gz');
  assert.equal(redactText('x' + 'y'.repeat(60)), 'x' + 'y'.repeat(60), 'letters only: a word, not a token');
});

test('redactText: empty and clean input, idempotent', () => {
  assert.equal(redactText(''), '');
  assert.equal(redactText('usage flush failed: connection refused'), 'usage flush failed: connection refused');
  const once = redactText(`a@b.io ${JWT} /x?token=1 1.2.3.4`);
  assert.equal(redactText(once), once);
});

test('maskEmail', () => {
  assert.equal(maskEmail('alice@example.com'), 'a***@example.com');
  assert.equal(maskEmail('a@b.io'), 'a***@b.io');
  assert.equal(maskEmail('@b.io'), '[email]');
  assert.equal(maskEmail('nope'), '[email]');
  assert.equal(maskEmail(''), '[email]');
});

test('redactPath: no query, no fragment, share token masked', () => {
  assert.equal(redactPath('/api/v1/projects?token=abc&x=1'), '/api/v1/projects');
  assert.equal(redactPath('/api/v1/share/' + TOKEN), '/api/v1/share/[token]');
  assert.equal(redactPath('/api/v1/share/abc/data?x=1'), '/api/v1/share/[token]/data');
  assert.equal(redactPath('/api/v1/invitations/abc'), '/api/v1/invitations/[token]');
  assert.equal(redactPath('/invitation/abc?x=1'), '/invitation/[token]');
  assert.equal(redactPath('/api/v1/invitations/accept'), '/api/v1/invitations/accept');
  assert.equal(redactPath('/a#frag?x'), '/a');
  assert.equal(redactPath('/user/bob@x.fr/profile'), '/user/[email]/profile');
  assert.equal(redactPath(''), '');
  assert.equal(redactPath(undefined), undefined);
});

test('errMessage / redactLogValue: strings, errors, nested objects, cycles', () => {
  assert.equal(errMessage(new Error('bad mail to a@b.io')), 'bad mail to [email]');
  assert.equal(errMessage('x@y.io'), '[email]');
  assert.equal(errMessage(undefined), 'undefined');
  const e = new Error('lookup a@b.io failed');
  const r = redactLogValue(e) as Error;
  assert.ok(r instanceof Error);
  assert.equal(r.message, 'lookup [email] failed');
  assert.ok(!String(r.stack).includes('a@b.io'));
  assert.match(r.stack!, /redact\.test/, 'the stack stays readable');
  const getter = Object.defineProperty(new Error('x'), 'who', { get: () => 'a@b.io', enumerable: true });
  assert.equal((redactLogValue(getter) as { who?: string }).who, '[email]');
  const broken = Object.defineProperty(new Error('x'), 'who', { get: () => { throw new Error('no'); }, enumerable: true });
  assert.doesNotThrow(() => redactLogValue(broken));
  assert.equal(e.message, 'lookup a@b.io failed', 'the original is untouched');
  const o: Record<string, unknown> = { msg: 'ip 1.2.3.4', nested: { list: ['a@b.io', 3, null] }, n: 5 };
  o.self = o;
  const out = redactLogValue(o) as Record<string, unknown>;
  assert.equal(out.msg, 'ip [ip]');
  assert.deepEqual((out.nested as { list: unknown[] }).list, ['[email]', 3, null]);
  assert.equal(out.n, 5);
  assert.equal(redactLogValue(undefined), undefined);
  let deep: Record<string, unknown> = { s: 'a@b.io' };
  for (let i = 0; i < 20; i++) deep = { deep };
  assert.doesNotThrow(() => redactLogValue(deep));
});

test('pino hook: message, merged object and error of a real log line are redacted', () => {
  const lines: string[] = [];
  const sink = new Writable({ write(c, _e, cb) { lines.push(String(c)); cb(); } });
  const log = pino({ hooks: { logMethod(args, method) { method.apply(this, redactLogArgs(args)); } } }, sink);
  log.info('mail to a@b.io failed from 203.0.113.7');
  log.error({ err: new Error('bad ' + JWT), url: '/x?token=abc' }, 'reset /login/reset-password?token=abc');
  log.warn({ nested: { who: 'c@d.io' } });
  const all = lines.join('');
  for (const secret of ['a@b.io', 'c@d.io', '203.0.113.7', JWT, 'token=abc']) assert.ok(!all.includes(secret), secret);
  assert.equal(lines.length, 3);
  assert.match(all, /\[email\]/);
  assert.match(all, /token=\[redacted\]/);
});

test('request log: the real status is written, and no header, cookie, query string or token', async () => {
  const lines: string[] = [];
  const sink = new Writable({ write(c, _e, cb) { lines.push(String(c)); cb(); } });
  const http = pinoHttp({ hooks: { logMethod(args, method) { method.apply(this, redactLogArgs(args)); } }, serializers: logSerializers }, sink);
  const server = createServer((req, res) => {
    http(req, res);
    res.statusCode = req.url!.startsWith('/missing') ? 404 : 418;
    res.setHeader('set-cookie', 'st_session=' + JWT);
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { cookie: 'st_session=short-secret', authorization: 'Bearer sk_' + TOKEN, 'x-csrf-token': 'csrf-secret' };
  await fetch(`${base}/api/v1/share/abc?token=qs-secret`, { headers });
  await fetch(`${base}/missing?code=qs-secret`, { headers });
  await new Promise((ok) => server.close(ok));
  assert.deepEqual(lines.map((l) => JSON.parse(l).res), [{ statusCode: 418 }, { statusCode: 404 }]);
  assert.equal(JSON.parse(lines[0]).req.url, '/api/v1/share/[token]');
  for (const secret of ['short-secret', 'csrf-secret', 'qs-secret', TOKEN, JWT, 'cookie', 'authorization']) assert.ok(!lines.join('').includes(secret), secret);
});

test('request log: a body that is not valid JSON is not written, neither whole nor quoted in the message or the stack', async () => {
  const lines: string[] = [];
  const sink = new Writable({ write(c, _e, cb) { lines.push(String(c)); cb(); } });
  const log = pino({ hooks: { logMethod(args, method) { method.apply(this, redactLogArgs(args)); } } }, sink);
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((err: Error, _req: Request, res: Response, _next: () => void) => {
    log.error({ err, again: err, context: 'ExceptionsHandler' });
    log.error(err);
    res.status(400).end();
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const bodies = ['{"password": hunter2}', 'hunter2', '{"password":"hunter2', '{"password":"hunter2"}}', '{"a":1,\n    at hunter2 (x:1:1)', '{"csv": "' + 'hunter2,'.repeat(250_000)];
  for (const body of bodies) assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 400);
  await new Promise((ok) => server.close(ok));
  assert.equal(lines.length, bodies.length * 2);
  for (const l of lines) {
    assert.ok(!l.includes('hunter2'), l.slice(0, 500));
    assert.ok(l.length < 10_000, `${l.length} characters`);
    assert.equal(JSON.parse(l).err.message, 'the request body could not be read');
  }
});

test('redactLogValue: the stack of a body error keeps its frames and drops a message line that looks like one', () => {
  const e = Object.assign(new SyntaxError('Unexpected token in "x\n    at hunter2 (a:1:1)"'), { body: 'hunter2' });
  const r = redactLogValue(e) as Error & { body?: string };
  assert.ok(!Object.hasOwn(r, 'body') && !r.stack!.includes('hunter2'), r.stack);
  assert.match(r.stack!, /redact\.test/);
  assert.equal(e.body, 'hunter2', 'the original is untouched');
});

test('redactLogValue: long strings are cut after the redaction, just above the limit and not at it', () => {
  const at = 'x'.repeat(MAX_LOG_STRING);
  assert.equal(redactLogValue(at), at);
  assert.equal(redactLogValue(at + 'y'), `${at}… [1 more characters]`);
  const mail = redactLogValue('x '.repeat(MAX_LOG_STRING / 2 - 2) + 'alice@example.com tail'.repeat(3)) as string;
  assert.ok(!mail.includes('alice') && !mail.includes('ali'), mail.slice(-60));
  assert.ok((redactLogValue(new Error(at + at)) as Error).message.length < MAX_LOG_STRING + 50);
});

test('redactLogValue: an object seen twice or nested too deep is never written as it came', () => {
  const who = { mail: 'a@b.io' };
  assert.deepEqual(redactLogValue({ one: who, two: who, list: [who] }), { one: { mail: '[email]' }, two: { mail: '[email]' }, list: [{ mail: '[email]' }] });
  let deep: Record<string, unknown> = { mail: 'a@b.io' };
  for (let i = 0; i < 8; i++) deep = { deep };
  assert.ok(!JSON.stringify(redactLogValue(deep)).includes('a@b.io'));
  const loop: Record<string, unknown> = { mail: 'a@b.io' };
  loop.self = loop;
  const out = redactLogValue(loop) as Record<string, unknown>;
  assert.equal(out.self, out, 'the copy points to itself, not to the original');
});

function run(https: boolean) {
  const headers = new Map<string, string>();
  let called = false;
  securityHeaders({ https })({} as Request, { setHeader: (k: string, v: string) => headers.set(k.toLowerCase(), v) } as unknown as Response, () => { called = true; });
  return { headers, called };
}

test('securityHeaders: set on every response, HSTS only over https', () => {
  const http = run(false);
  assert.equal(http.called, true);
  assert.equal(http.headers.get('content-security-policy'), BASE_CSP);
  assert.match(BASE_CSP, /frame-ancestors 'self'/);
  assert.match(BASE_CSP, /object-src 'none'/);
  assert.equal(http.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(http.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(http.headers.get('permissions-policy'), PERMISSIONS_POLICY);
  assert.equal(http.headers.has('strict-transport-security'), false);
  const https = run(true);
  assert.equal(https.headers.get('strict-transport-security'), HSTS);
});

test('redactText: long lines without an email take linear time (no backtracking over each start position)', () => {
  const n = 200_000;
  for (const s of ['a'.repeat(n), '%'.repeat(n), 'a@' + 'b.'.repeat(n / 2), 'a@'.repeat(n / 2), 'x.'.repeat(n / 2) + '@', ('a@b.c' + 'x'.repeat(50)).repeat(n / 55)]) {
    const t = performance.now();
    redactText(s);
    assert.ok(performance.now() - t < 1000, `${s.slice(0, 4)}… took ${Math.round(performance.now() - t)} ms`);
  }
  assert.equal(redactText('x'.repeat(5000) + ' bob.smith@example.com'), 'x'.repeat(5000) + ' [email]');
});

test('redactText: emails right after another one are still found, same matches as the plain regex', () => {
  assert.equal(redactText('a@x.com+b@y.com'), '[email][email]');
  assert.equal(redactText('a@x.com%2Cb@y.com'), '[email][email]');
  assert.equal(redactText('to a@x.com, b@y.com.'), 'to [email], [email].');
  assert.equal(redactText('a@b@c.io'), 'a@[email]');
  assert.equal(redactText('@x.com x@ @'), '@x.com x@ @');
  // every string up to 6 characters over a small alphabet: same output as the regex it replaces
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
  const alphabet = ['a', '@', '.', '+', '-'];
  let level = [''];
  for (let len = 1; len <= 6; len++) {
    level = level.flatMap((p) => alphabet.map((c) => p + c));
    for (const s of level) assert.equal(redactText(s), s.replace(EMAIL, '[email]'), JSON.stringify(s));
  }
});
