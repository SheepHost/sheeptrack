import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { llmsTxt, sdkVersion } from './llms.js';

test('llms.txt installs the version of the web SDK in this repository, whatever the release', () => {
  const { version } = JSON.parse(readFileSync(new URL('../../../../packages/sdk-web/package.json', import.meta.url), 'utf8')) as { version: string };
  assert.equal(sdkVersion(), version);
  const text = llmsTxt('https://st.example.com', sdkVersion());
  assert.ok(text.includes(`npm install @sheeptrack/web@^${version} `));
  assert.ok(text.includes(`upgrade if older than ${version}.`));
});

test('sdkVersion: next to the bundles (image), one level above (repository), else the latest', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdk-'));
  const dir = join(root, 'sdk');
  mkdirSync(dir);
  assert.equal(sdkVersion(dir), 'latest');
  assert.ok(llmsTxt('https://st.example.com', 'latest').includes('npm install @sheeptrack/web@latest '));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'other', version: '9.9.9' }));
  assert.equal(sdkVersion(dir), 'latest', 'the package.json of something else is not the version of the SDK');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@sheeptrack/web', version: '1.2.3' }));
  assert.equal(sdkVersion(dir), '1.2.3');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@sheeptrack/web', version: '1.3.0' }));
  assert.equal(sdkVersion(dir), '1.3.0');
});
