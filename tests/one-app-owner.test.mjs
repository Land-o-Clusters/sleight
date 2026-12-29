// One place decides whether sleight may use an app now: app-access.mjs. Another file that asks the Always list or a T3 thread's
// list the same question is how two places came to disagree (gateA, 2026-12-24). Windows' own driver isn't covered. It keeps its
// answers itself, and its app tools are switched off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../plugins/sleight/', import.meta.url));
// These two files are the lists, and say what a row allows.
const OWN = ['lib/app-access.mjs', 'lib/preapproved.mjs', 'lib/thread-approvals.mjs'];
const asks = source => /\.(?:allows|unbound)(?:\?\.)?\(/.test(source.replace(/^\s*\/\/.*$/gm, ''));

test('no file but app-access.mjs asks a list whether an app is allowed', () => {
  assert.equal(asks("if (preapproved?.allows(app, 'low')) go();"), true);
  assert.equal(asks('// preapproved.allows(app) is what this used to say'), false);
  const files = readdirSync(root, { recursive: true }).map(name => name.replaceAll('\\', '/')).filter(name => /\.(?:mjs|js|tsx?)$/.test(name) && !/(?:^|\/)(?:vendor|node_modules|tests)\//.test(name));
  assert.ok(files.length > 200, 'the plugin was found');
  assert.deepEqual(files.filter(name => !OWN.includes(name) && asks(readFileSync(root + name, 'utf8'))), []);
});
