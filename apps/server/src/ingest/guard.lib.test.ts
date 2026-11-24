import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ipBucket, sniffApiKey } from './guard.lib.js';

test('ipBucket: IPv4 as is, missing address in one shared bucket', () => {
  assert.equal(ipBucket('203.0.113.7'), '203.0.113.7');
  assert.equal(ipBucket(undefined), 'unknown');
  assert.equal(ipBucket(''), 'unknown');
});

test('ipBucket: every address of one IPv6 /64 shares a bucket, whatever the notation', () => {
  const b = ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
  assert.equal(b, '2001:db8:1:2::/64');
  assert.equal(ipBucket('2001:DB8:1:2::1'), b);
  assert.equal(ipBucket('2001:0db8:0001:0002:0000:0000:0000:0001'), b);
  assert.equal(ipBucket('2001:db8:1:2:ffff:ffff:ffff:ffff'), b);
  assert.equal(ipBucket('2001:db8:1:2::'), b);
  assert.notEqual(ipBucket('2001:db8:1:3::1'), b, 'the next /64 is another subscriber');
  assert.notEqual(ipBucket('2001:db8:1:2::1'), ipBucket('2001:db9:1:2::1'));
});

test('ipBucket: compressed forms at the edges', () => {
  assert.equal(ipBucket('::1'), '0:0:0:0::/64');
  assert.equal(ipBucket('::'), '0:0:0:0::/64');
  assert.equal(ipBucket('2001:db8::'), '2001:db8:0:0::/64');
  assert.equal(ipBucket('2001:db8::1:2:3:4'), '2001:db8:0:0::/64'); // "::" covering 3 groups, 4 given after it
  assert.equal(ipBucket('1:2:3::5:6'), '1:2:3:0::/64'); // the /64 boundary falls inside the "::"
  assert.equal(ipBucket('fe80::1%eth0'), 'fe80:0:0:0::/64', 'zone id dropped');
});

test('ipBucket: IPv4-mapped addresses use the IPv4 bucket, in both notations', () => {
  assert.equal(ipBucket('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(ipBucket('::ffff:cb00:7107'), '203.0.113.7');
  assert.equal(ipBucket('::FFFF:255.255.255.255'), '255.255.255.255');
  assert.equal(ipBucket('::ffff:0.0.0.0'), '0.0.0.0');
});

test('ipBucket: garbage cannot grow the key space unboundedly', () => {
  assert.equal(ipBucket('x'.repeat(500)).length, 64);
});

const body = (s: string) => Buffer.from(s);

test('sniffApiKey: reads the key SDKs put first, without parsing', () => {
  assert.equal(sniffApiKey(body('{"api_key":"pk_abc-123_DEF","sent_at":"x","batch":[]}')), 'pk_abc-123_DEF');
  assert.equal(sniffApiKey(body('{ "api_key" : "pk_abc" }')), 'pk_abc');
  assert.equal(sniffApiKey(body('{"batch":[],"api_key":"pk_late"}')), 'pk_late', 'any position inside the head');
});

test('sniffApiKey: no hint when there is nothing usable', () => {
  assert.equal(sniffApiKey(Buffer.alloc(0)), undefined);
  assert.equal(sniffApiKey(body('{}')), undefined);
  assert.equal(sniffApiKey(body('{"api_key":"sk_secret"}')), undefined, 'not a public key');
  assert.equal(sniffApiKey(body('{"api_key":null}')), undefined);
  assert.equal(sniffApiKey(body(`{"api_key":"pk_${'a'.repeat(98)}"}`)), undefined, 'longer than any key (100)');
  assert.equal(sniffApiKey(body(`{"api_key":"pk_${'a'.repeat(97)}"}`)), `pk_${'a'.repeat(97)}`, 'exactly 100');
  assert.equal(sniffApiKey(body('{"api_key":"pk_a\\"b"}')), undefined, 'escaped quote');
});

test('sniffApiKey: only the head is read (bounded work on a 2 MiB body)', () => {
  const pad = 'x'.repeat(1010);
  assert.equal(sniffApiKey(body(`{"p":"${pad}","api_key":"pk_far"}`)), undefined);
  // a key cut in the middle by the window is not a hint either
  assert.equal(sniffApiKey(body(`{"p":"${'x'.repeat(980)}","api_key":"pk_cut_by_the_window_${'z'.repeat(40)}"}`)), undefined);
  assert.equal(sniffApiKey(Buffer.concat([body('{"api_key":"pk_ok"'), Buffer.alloc(2 * 1024 * 1024, 0x20)])), 'pk_ok');
});

test('sniffApiKey: binary garbage does not throw', () => {
  assert.equal(sniffApiKey(Buffer.from([0xff, 0xfe, 0x00, 0x1f, 0x8b, 0x22])), undefined);
});
