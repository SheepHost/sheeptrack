import { test } from 'node:test';
import assert from 'node:assert/strict';
import { API_KEY_SCOPES, canWrite, hasScope, missingScope, READ_ONLY_RESOURCES, RESOURCES } from './scopes.js';

test('wildcards keep their old meaning, resource scopes narrow to one area', () => {
  assert.equal(hasScope(['read'], 'read', 'flags'), true);
  assert.equal(hasScope(['read'], 'read'), true);
  assert.equal(hasScope(['write'], 'write', 'analytics'), true);
  assert.equal(hasScope(['flags:write'], 'write', 'flags'), true);
  assert.equal(hasScope(['flags:write'], 'write', 'analytics'), false, 'other area');
  assert.equal(hasScope(['flags:write'], 'read', 'flags'), false, 'write does not imply read');
  assert.equal(hasScope(['flags:read'], 'write', 'flags'), false);
  assert.equal(hasScope(['analytics:read'], 'read'), false, 'routes without a resource only accept the wildcard');
  assert.equal(hasScope(undefined, 'read', 'flags'), false);
  assert.equal(hasScope([], 'read', 'flags'), false);
});

test('standalone scopes are exact, a resource never turns them into something else', () => {
  assert.equal(hasScope(['sourcemaps'], 'sourcemaps'), true);
  assert.equal(hasScope(['sourcemaps'], 'read'), false);
  assert.equal(hasScope(['flags:sourcemaps'], 'sourcemaps', 'flags'), false);
  assert.equal(hasScope(['errors:read'], 'sourcemaps', 'errors'), false);
});

test('any-resource routes accept a key holding a read or write scope for at least one area', () => {
  assert.equal(hasScope(['flags:read'], 'read', '*'), true);
  assert.equal(hasScope(['read'], 'read', '*'), true);
  assert.equal(hasScope(['flags:write'], 'read', '*'), true, 'a write-only key may open /mcp: it gets the write tools it is allowed');
  assert.equal(hasScope(['write'], 'read', '*'), true);
  assert.equal(hasScope(['export'], 'read', '*'), false);
  assert.equal(hasScope(['sourcemaps'], 'read', '*'), false);
  assert.equal(hasScope([], 'read', '*'), false);
});

test('any-resource routes: a read-only scope never grants write, whatever the area', () => {
  assert.equal(hasScope(['flags:read'], 'write', '*'), false);
  assert.equal(hasScope(['read'], 'write', '*'), false);
  assert.equal(hasScope(['flags:read', 'errors:read'], 'write', '*'), false);
  assert.equal(hasScope(['export', 'sourcemaps'], 'write', '*'), false);
  assert.equal(hasScope([], 'write', '*'), false);
  assert.equal(hasScope(undefined, 'write', '*'), false);
  assert.equal(hasScope(['flags:write'], 'write', '*'), true);
  assert.equal(hasScope(['flags:read', 'errors:write'], 'write', '*'), true, 'one write scope among read ones');
  assert.equal(hasScope(['write'], 'write', '*'), true);
  // Other needs keep their exact meaning with '*'.
  assert.equal(hasScope(['flags:read'], 'sourcemaps', '*'), false);
  assert.equal(hasScope(['sourcemaps'], 'sourcemaps', '*'), true);
  assert.equal(hasScope(['flags:write'], 'export', '*'), false);
});

test('a key that can write anywhere acts as a member', () => {
  assert.equal(canWrite(['read']), false);
  assert.equal(canWrite(['flags:read', 'export']), false);
  assert.equal(canWrite(['write']), true);
  assert.equal(canWrite(['flags:write']), true);
  assert.equal(canWrite(undefined), false);
});

test('scope catalog: wildcards, standalone scopes, then read and write per resource, without duplicates', () => {
  assert.deepEqual(API_KEY_SCOPES.slice(0, 4), ['read', 'write', 'export', 'sourcemaps']);
  assert.equal(API_KEY_SCOPES.length, 4 + RESOURCES.length * 2 + READ_ONLY_RESOURCES.length);
  assert.ok(API_KEY_SCOPES.includes('sharing:write') && API_KEY_SCOPES.includes('project:read'));
  assert.ok(!API_KEY_SCOPES.includes('project:write'), 'the project settings have no write route for a key');
  assert.equal(new Set(API_KEY_SCOPES).size, API_KEY_SCOPES.length);
});

test('missing scope message names the narrow scope and the wildcard', () => {
  assert.equal(missingScope('write', 'flags'), '"flags:write" (or "write")');
  assert.equal(missingScope('sourcemaps'), '"sourcemaps"');
  assert.equal(missingScope('read', '*'), '"read"');
});
