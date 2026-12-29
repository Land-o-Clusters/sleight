import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { helperBuildKey, helperBuildRecipes } from '../plugins/sleight/lib/direct-browser/host-cache.mjs';
import * as driver from '../plugins/sleight/lib/mac-driver/build.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const lib = new URL('../plugins/sleight/lib/', import.meta.url);
const native = new URL('mac-driver/native/', lib);

test('a verified Glide bank needs neither a Swift scan nor a staging folder', async t => {
  const info = driver.macDriverBuildInfo(driver.macDriverSource());
  const files = readdirSync(native).filter(name => /^Driver[A-Za-z0-9]*\.swift$/.test(name)).sort()
    .map(name => [name, hash(readFileSync(new URL(name, native)))]);
  const fingerprint = hash(JSON.stringify([driver.macDriverSourceContract(), files]));
  t.diagnostic(JSON.stringify({ fingerprint, ...info }));
  const root = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'sleight-rest-')));
  const sources = { 'peer-host.c': hash(readFileSync(new URL('direct-browser/native/peer-host.c', lib))),
    'glide-engine.swift': info.sourceHash };
  const bank = join(root, helperBuildKey(sources)), record = join(bank, 'build.json');
  mkdirSync(bank, { mode: 0o700 });
  const binaries = {};
  for (const name of ['peer-host', 'glide-engine']) {
    writeFileSync(join(bank, name), name, { mode: 0o700 });
    binaries[name] = hash(name);
  }
  const data = { protocol: 1, arch: process.arch, sources, recipes: helperBuildRecipes(sources), binaries };
  writeFileSync(record, JSON.stringify(data), { mode: 0o600 });
  const hook = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith('build.mjs?warm')) return result;
    return { ...result, source: String(result.source)
      .replace('export function macDriverSource() {', "export function macDriverSource() { throw Error('scanned');")
      .replace('await mkdtemp(', "await Promise.reject(Error('staged')) || await mkdtemp(") };
  } });
  t.after(() => hook.deregister());
  const warm = await import(new URL('mac-driver/build.mjs?warm', lib));
  assert.deepEqual(warm.macDriverBuildInfo(), info);
  const options = { platform: 'darwin', cacheRoot: root, tools: () => false, prebuilt: () => null };
  const receipt = await warm.prepareMacDriver(options);
  assert.equal(receipt.build, info.build);
  const spawn = () => receipt.spawn({ nonce: '1'.repeat(64) });
  for (const fault of ['empty recipes', 'missing recipe', 'changed recipe', 'changed source hash', 'changed bytes']) {
    await t.test(fault, async () => {
      const copy = structuredClone(data);
      if (fault === 'empty recipes') copy.recipes = {};
      if (fault === 'missing recipe') delete copy.recipes;
      if (fault === 'changed recipe') copy.recipes['glide-engine'].args.push('-Onone');
      if (fault === 'changed source hash') copy.sources['glide-engine.swift'] = '0'.repeat(64);
      writeFileSync(record, JSON.stringify(copy));
      if (fault === 'changed bytes') writeFileSync(receipt.binary, 'changed');
      assert.throws(spawn, /HOST_PACKAGE_MISMATCH/);
      assert.equal((await driver.prepareMacDriver(options)).code, 'APPLE_TOOLS_MISSING');
    });
  }
});
