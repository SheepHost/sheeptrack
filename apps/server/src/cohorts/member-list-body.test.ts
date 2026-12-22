import assert from 'node:assert/strict';
import { test } from 'node:test';
import { takesMemberList } from './member-list-body.js';

test('only the two routes that take a member list skip the global 1 MB parser', () => {
  const p = '/api/v1/projects/0b0f/cohorts';
  for (const [m, path] of [['POST', p], ['POST', `${p}/`], ['PUT', `${p}/c1/members`], ['PUT', `${p.toUpperCase()}/c1/members/`]]) assert.equal(takesMemberList(m, path), true, `${m} ${path}`);
  for (const [m, path] of [['GET', p], ['PATCH', `${p}/c1`], ['POST', `${p}/c1/recompute`], ['PUT', p], ['POST', `${p}/c1/members`], ['PUT', `${p}/c1/members.csv`], ['POST', `/x${p}`], ['POST', '/api/v1/projects/0b0f/dashboards']]) assert.equal(takesMemberList(m, path), false, `${m} ${path}`);
});
