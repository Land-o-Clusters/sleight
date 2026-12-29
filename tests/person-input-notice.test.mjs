import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readConsentHostSource } from '../bench/consent-host-source.mjs';

test('person interruptions have an ambient menu state and no notice or ask panel', () => {
  const host = readConsentHostSource();
  const client = readFileSync(new URL('../plugins/sleight/lib/hand/client.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(host + client, /GlidePersonControl|GlidePersonFrame|showPersonInput|glide-person/);
  assert.match(host, /"yielding": "hollow-green"/);
  assert.match(host, /Waiting while you use /);
  assert.match(host, /Continues by itself\./);
  assert.match(host, /ring.detail == "person" \? "perch-wait"/);
  assert.match(host, /event.detail == "person" \{ tl.to/);
});
