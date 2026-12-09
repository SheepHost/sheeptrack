// Deleting a flag that other flags or a running experiment still use is refused; flags keyed like Object.prototype members are served.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let p: { id: string; publicKey: string };
const base = () => `/api/v1/projects/${p.id}`;
const TWO = [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }];

before(async () => {
  h = await start();
  A = await signup(h.base, 'flags-delete');
  p = (await A.client.req('POST', '/api/v1/projects', { name: `flags-del-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
});
after(() => h?.close());

const uniq = (s: string) => `${s}-${randomUUID().slice(0, 8)}`;
const make = async (over: object = {}) => (await A.client.req('POST', `${base()}/flags`, { key: uniq('f'), active: true, rolloutPercent: 100, ...over })).json;
const del = (id: string) => A.client.req('DELETE', `${base()}/flags/${id}`);
const exists = async (id: string) => (await A.client.req('GET', `${base()}/flags/${id}`)).status === 200;

test('a flag that other flags depend on is not deleted: 409 lists them, and nothing changes', async () => {
  const parent = await make();
  const c2 = await make({ dependsOn: parent.key, key: uniq('b-child') });
  const c1 = await make({ dependsOn: parent.key, key: uniq('a-child') });
  const r = await del(parent.id);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.code, 'flag_in_use');
  assert.deepEqual(r.json.dependentFlags.map((x: { key: string }) => x.key), [c1.key, c2.key].sort());
  assert.deepEqual(r.json.runningExperiments, []);
  assert.match(r.json.message, new RegExp(c1.key));
  assert.equal(await exists(parent.id), true);
  assert.equal((await A.client.req('GET', `${base()}/flags/${c1.id}`)).json.effectiveActive, true, 'the dependent is still on');
  // Once the dependents let go (or are deleted), the delete goes through; the child itself can always be deleted.
  assert.equal((await A.client.req('PATCH', `${base()}/flags/${c1.id}`, { dependsOn: null })).status, 200);
  assert.equal((await del(parent.id)).status, 409, 'one dependent left');
  assert.equal((await del(c2.id)).status, 204);
  assert.equal((await del(parent.id)).status, 204);
  assert.equal(await exists(parent.id), false);
});

test('a flag with the same key in the other environment, or only a similar key, does not block the delete', async () => {
  const key = uniq('env');
  const prod = await make({ key, environment: 'prod' });
  const dev = await make({ key, environment: 'dev' });
  const devChild = await make({ key: uniq('dev-child'), environment: 'dev', dependsOn: key });
  assert.equal((await del(prod.id)).status, 204, 'the only dependent is in dev');
  assert.equal((await del(dev.id)).status, 409);
  await make({ key: `${key}-2`, dependsOn: undefined });
  assert.equal((await del(devChild.id)).status, 204);
  assert.equal((await del(dev.id)).status, 204);
});

test('a flag used by a running experiment is not deleted; a draft or stopped one does not block', async () => {
  const f = await make({ variants: TWO });
  const exp = (await A.client.req('POST', `${base()}/experiments`, { name: 'Checkout test', flagId: f.id, goal: { kind: 'event', event: 'purchase' } })).json;
  assert.equal(exp.status, 'draft');
  const draftDel = await del(f.id);
  assert.equal(draftDel.status, 204, 'draft: nothing is running');
  // running
  const g = await make({ variants: TWO });
  const e2 = (await A.client.req('POST', `${base()}/experiments`, { name: 'Pricing test', flagId: g.id, goal: { kind: 'event', event: 'purchase' } })).json;
  assert.equal((await A.client.req('POST', `${base()}/experiments/${e2.id}/start`)).status, 201);
  const r = await del(g.id);
  assert.equal(r.status, 409, r.text);
  assert.deepEqual(r.json.runningExperiments.map((x: { name: string }) => x.name), ['Pricing test']);
  assert.deepEqual(r.json.dependentFlags, []);
  assert.match(r.json.message, /Pricing test/);
  assert.equal(await exists(g.id), true);
  // both reasons at once
  const child = await make({ dependsOn: g.key });
  const both = await del(g.id);
  assert.equal(both.json.dependentFlags.length, 1);
  assert.equal(both.json.runningExperiments.length, 1);
  // stopped
  assert.equal((await A.client.req('POST', `${base()}/experiments/${e2.id}/stop`, {})).status, 201);
  assert.equal((await del(g.id)).status, 409, 'still has a dependent');
  assert.equal((await del(child.id)).status, 204);
  assert.equal((await del(g.id)).status, 204, 'the experiment is stopped');
});

test('flags keyed __proto__, constructor or toString are served like any other, with their own payload only', async () => {
  const keys = ['__proto__', 'constructor', 'toString'];
  const made = [];
  for (const key of keys) {
    const r = await A.client.req('POST', `${base()}/flags`, { key, active: true, rolloutPercent: 100, variants: [{ key: 'toString', weight: 50 }, { key: 'constructor', weight: 50 }] });
    assert.equal(r.status, 201, r.text);
    made.push(r.json);
  }
  const web = new Client(h.base, { origin: 'https://shop.example.com' });
  const res = await web.req('POST', '/i/v1/flags', { api_key: p.publicKey, distinct_id: 'u-1' });
  assert.equal(res.status, 200, res.text);
  for (const key of keys) {
    assert.ok(Object.hasOwn(res.json.flags, key), `${key} is in the answer`);
    assert.equal(res.json.flags[key].enabled, true, key);
    assert.ok(['toString', 'constructor'].includes(res.json.flags[key].variant), key);
    assert.equal('payload' in res.json.flags[key], false, `${key}: no inherited payload`);
  }
  for (const f of made) assert.equal((await del(f.id)).status, 204);
});
