import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isButton, requestPath, whatTheySaw, type Around } from './issues.seen.js';

const AT = new Date('2026-05-01T10:00:00.000Z');
const ev = (name: string, ms: number, props: Record<string, unknown> = {}): Around => ({ name, ts: new Date(AT.getTime() + ms), props });
const click = (ms = 0, fp = 'fp', selector = 'form > button#pay') => ev('$errorclick', ms, { fingerprint: fp, selector });
const rage = (ms = 0, selector = 'form > button#pay') => ev('$rageclick', ms, { selector, count: 3 });
const dead = (ms = 1000, selector = 'form > button#pay') => ev('$deadclick', ms, { selector });
const net = (status: unknown, ms = -500, url = 'https://api.example/v1/pay?token=secret#x') => ev('$network', ms, { status, url });
const saw = (...e: Around[]) => whatTheySaw('fp', AT, e);

test('what the visitor saw: nothing is said without a recorded fact', () => {
  assert.equal(saw(), null);
  assert.equal(saw(rage(), dead()), null, 'rage clicks not tied to this error');
  assert.equal(saw(click(0, 'other'), rage(), dead()), null, 'the click led to another error');
  assert.equal(saw(net(200)), null);
  assert.equal(saw(net(0)), null, 'status 0: blocked, offline or aborted, we cannot tell');
  assert.equal(saw(net('500')), null, 'a status that is not a number');
  assert.equal(saw(net(500, -2001)), null, 'too long before the error');
  assert.equal(saw(net(500, 1)), null, 'after the error: not before it');
  assert.equal(saw(click(-1501)), null, 'a click too far from the error');
});

test('what the visitor saw: blocked button, failed request, repeated clicks, single click', () => {
  assert.deepEqual(saw(click(), rage(), dead(), net(500)), { kind: 'blocked', button: true });
  assert.deepEqual(saw(click(0, 'fp', 'div.card'), rage(0, 'div.card'), dead(1000, 'div.card')), { kind: 'blocked', button: false });
  assert.deepEqual(saw(click(), rage(), dead(1000, 'div.other')), { kind: 'repeated', button: true }, 'the dead click is elsewhere');
  assert.deepEqual(saw(click()), { kind: 'click', button: true });
  assert.deepEqual(saw(net(500, -2000)), { kind: 'request', status: 500, path: '/v1/pay', afterClick: false }, 'query and fragment are never repeated');
  assert.deepEqual(saw(click(-600), net(404, -500)), { kind: 'request', status: 404, path: '/v1/pay', afterClick: true });
  assert.deepEqual(saw(click(-100), net(503, -500)), { kind: 'request', status: 503, path: '/v1/pay', afterClick: false }, 'the request was before the click');
  assert.equal((saw(net(500, -900, '/old'), net(502, -100, '/new')) as { path: string }).path, '/new', 'the latest failed request');
});

test('a button is the last element of the selector; a path never keeps the host', () => {
  assert.deepEqual(['button', 'div > button.primary', 'nav button[data-x]', 'div.button', 'button-group', 'button > span', ''].map(isButton), [true, true, true, false, false, false, false]);
  assert.deepEqual(['https://a.example', '/a/b?c', 'https://a.example/x#y', ''].map(requestPath), ['/', '/a/b', '/x', '/']);
});
