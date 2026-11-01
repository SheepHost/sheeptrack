import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../config.js';
import { invitationLink } from './orgs.controller.js';

test('invitation e-mail link targets the dashboard route /invitation/:token', () => {
  assert.equal(invitationLink('abc_DEF-123'), `${config.publicUrl}/invitation/abc_DEF-123`);
  assert.equal(invitationLink('a/b?c'), `${config.publicUrl}/invitation/a%2Fb%3Fc`);
});
