import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formEncode, signStripePayload, verifyStripeSignature } from './stripe.js';

test('formEncode flattens nested objects and arrays the way Stripe expects', () => {
  const p = formEncode({ mode: 'subscription', line_items: [{ price: 'price_1', quantity: 1 }], metadata: { org: 'o1' }, skip: undefined, none: null });
  assert.equal(decodeURIComponent(p.toString()), 'mode=subscription&line_items[0][price]=price_1&line_items[0][quantity]=1&metadata[org]=o1');
});

test('webhook signature: valid, tampered, wrong secret, stale, malformed', () => {
  const body = '{"id":"evt_1"}', secret = 'whsec_test', now = 1_700_000_000_000;
  const header = signStripePayload(body, secret, now / 1000);
  assert.equal(verifyStripeSignature(Buffer.from(body), header, secret, now), true);
  assert.equal(verifyStripeSignature(Buffer.from(body), `v0=abc,${header},v1=00`, secret, now), true, 'extra schemes and signatures are ignored');
  assert.equal(verifyStripeSignature(Buffer.from('{"id":"evt_2"}'), header, secret, now), false);
  assert.equal(verifyStripeSignature(Buffer.from(body), header, 'whsec_other', now), false);
  assert.equal(verifyStripeSignature(Buffer.from(body), header, secret, now + 301_000), false);
  for (const h of [undefined, '', 't=abc,v1=00', `t=${now / 1000}`, 'garbage']) assert.equal(verifyStripeSignature(Buffer.from(body), h, secret, now), false);
});

test('checkoutTax: nothing when off; automatic tax, billing address, tax id and the customer updates when on', async () => {
  const { checkoutTax, formEncode } = await import('./stripe.js');
  assert.deepEqual(checkoutTax(false), {});
  const on = formEncode(checkoutTax(true));
  assert.equal(on.get('automatic_tax[enabled]'), 'true');
  assert.equal(on.get('billing_address_collection'), 'required');
  assert.equal(on.get('tax_id_collection[enabled]'), 'true');
  assert.equal(on.get('customer_update[address]'), 'auto');
  assert.equal(on.get('customer_update[name]'), 'auto');
});
