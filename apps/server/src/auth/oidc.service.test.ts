import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { config } from '../config.js';
import { OidcService, googleOwnsEmail, isGoogleIssuer, oidcRedirectUri } from './oidc.service.js';

/** A minimal OIDC provider: only discovery, counted. */
async function provider() {
  let hits = 0;
  const server = http.createServer((req, res) => {
    if (req.url !== '/.well-known/openid-configuration') { res.writeHead(404).end(); return; }
    hits++;
    const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
      response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
    }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { issuer, hits: () => hits, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test('OIDC client cache: same settings reuse the discovery; a rotated secret, even of the same length, builds a new client', async () => {
  const p = await provider();
  try {
    const svc = new OidcService();
    const base = { issuer: p.issuer, clientId: 'app', clientSecret: 'secret-aaaa' };
    await svc.start(base);
    await svc.start({ ...base });
    assert.equal(p.hits(), 1, 'same issuer, client and secret: one discovery');
    await svc.start({ ...base, clientSecret: 'secret-bbbb' }); // same length as the old one
    assert.equal(p.hits(), 2, 'a rotated secret of the same length must not be served from the old client');
    await svc.start({ ...base, clientSecret: 'secret-bbbb' });
    assert.equal(p.hits(), 2);
    await svc.start({ ...base, clientId: 'other-app' });
    assert.equal(p.hits(), 3, 'another client id is another client');
  } finally { await p.close(); }
});

test('OIDC client cache: a failed discovery is not cached', async () => {
  const p = await provider();
  const dead = p.issuer;
  await p.close();
  const svc = new OidcService();
  await assert.rejects(svc.start({ issuer: dead, clientId: 'app', clientSecret: 's' }));
  const live = await provider();
  try {
    // Same key cannot be reused for another port, so check the map directly: nothing stays cached after the failure.
    assert.equal((svc as unknown as { cfgs: Map<string, unknown> }).cfgs.size, 0);
    await svc.start({ issuer: live.issuer, clientId: 'app', clientSecret: 's' });
    assert.equal(live.hits(), 1);
  } finally { await live.close(); }
});

test('isGoogleIssuer: the exact Google issuer only, never a look-alike', () => {
  assert.ok(isGoogleIssuer('https://accounts.google.com'));
  assert.ok(isGoogleIssuer('https://accounts.google.com/'));
  for (const other of [undefined, null, '', 'accounts.google.com', 'http://accounts.google.com', 'https://accounts.google.com.evil.example', 'https://evil.example/accounts.google.com', 'https://accounts.google.com/x', 'https://google.com', 'https://id.example.com']) {
    assert.equal(isGoogleIssuer(other), false, String(other));
  }
});

test('googleOwnsEmail: @gmail.com or a Workspace account, and verified', () => {
  const ok = { emailVerified: true };
  assert.ok(googleOwnsEmail({ ...ok, email: 'a@gmail.com' }));
  assert.ok(googleOwnsEmail({ ...ok, email: 'A@GMAIL.COM' }));
  assert.ok(googleOwnsEmail({ ...ok, email: 'a@corp.example', hostedDomain: 'corp.example' }));
  assert.ok(googleOwnsEmail({ ...ok, email: 'a@Corp.Example', hostedDomain: 'corp.example' }));
  assert.ok(!googleOwnsEmail({ ...ok, email: 'a@corp.example' }), 'no hd: verified once, not hosted by Google');
  assert.ok(!googleOwnsEmail({ ...ok, email: 'a@corp.example', hostedDomain: 'other.example' }), 'hd of another domain');
  assert.ok(!googleOwnsEmail({ ...ok, email: 'a@sub.corp.example', hostedDomain: 'corp.example' }));
  assert.ok(!googleOwnsEmail({ ...ok, email: '@gmail.com' }));
  assert.ok(!googleOwnsEmail({ ...ok, email: 'a@notgmail.com' }));
  assert.ok(!googleOwnsEmail({ ...ok, email: 'a@gmail.com.evil.example' }));
  assert.ok(!googleOwnsEmail({ emailVerified: false, email: 'a@gmail.com' }));
  assert.ok(!googleOwnsEmail({ emailVerified: false, email: 'a@corp.example', hostedDomain: 'corp.example' }));
  assert.ok(!googleOwnsEmail(ok));
});

test('account chooser: asked for on the Google instance login, not for another provider nor for an organization client', async () => {
  const p = await provider(), before = config.oidc;
  try {
    const svc = new OidcService(), client = { issuer: p.issuer, clientId: 'app', clientSecret: 's' };
    config.oidc = client;
    const generic = new URL((await svc.start()).url);
    assert.equal(generic.searchParams.get('prompt'), null);
    assert.equal(generic.searchParams.get('redirect_uri'), oidcRedirectUri());
    config.oidc = { ...client, issuer: 'https://accounts.google.com' };
    // Discovery of the real issuer is not reachable from a test: serve the local one for it.
    const cfgs = (svc as unknown as { configuration: (o?: object) => unknown }), real = cfgs.configuration.bind(svc);
    cfgs.configuration = (o) => real(o ?? client);
    assert.equal(new URL((await svc.start()).url).searchParams.get('prompt'), 'select_account');
    assert.equal(new URL((await svc.start(client)).url).searchParams.get('prompt'), null);
  } finally { config.oidc = before; await p.close(); }
});
