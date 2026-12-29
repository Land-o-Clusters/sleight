#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { forwarded, readSwiftSources, refusalCalls, registryURL, swiftFile, writeConstants } from './refusal-sites.mjs';

export const firstAllocatedId = 500000;
const lastId = 999999;
const identifier = /^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/;

function validateAllocations(registry) {
  const ids = new Set();
  for (const [name, id] of Object.entries(registry.names)) {
    assert.match(name, identifier);
    assert.ok(name !== 'unregistered' && Number.isInteger(id) && id > 0 && id <= lastId);
    assert.ok(Object.hasOwn(registry.sites, id) && !ids.has(id), 'duplicate or missing site ID ' + id);
    ids.add(id);
  }
  assert.equal(ids.size, Object.keys(registry.sites).length);
  const appended = [...ids].filter(id => id >= firstAllocatedId).sort((a, b) => a - b);
  for (const [index, id] of appended.entries()) {
    assert.equal(id, firstAllocatedId + index, 'allocation sequence has a gap');
    assert.equal(registry.sites[id][1], null);
  }
  return firstAllocatedId + appended.length;
}

export function allocateRefusalSite(registry, file, name) {
  const id = validateAllocations(registry);
  assert.match(file, swiftFile);
  assert.match(name, identifier);
  assert.ok(name !== 'unregistered' && !Object.hasOwn(registry.names, name), name + ' already allocated');
  assert.ok(id <= lastId, 'refusal site ID range exhausted');
  return { ...registry, sites: { ...registry.sites, [id]: [file, null] }, names: { ...registry.names, [name]: id } };
}

export function censusRefusalSites(sources, registry) {
  validateAllocations(registry);
  const sites = {}, passThrough = new Map();
  const relocated = new Map(Object.entries(registry.relocated ?? {}));
  for (const [file, source] of sources) {
    for (const call of refusalCalls(file, source)) {
      assert.ok(!call.args?.includes('#line'), file + ' has a line-derived refusal site');
      if (/\bsite:\s*site\s*$/.test(call.args)) {
        passThrough.set(file, (passThrough.get(file) ?? 0) + 1);
        continue;
      }
      const name = call.name ?? (call.kind.startsWith('verify') ?
        /,\s*\.(\w+)\s*$/.exec(call.args)?.[1] :
        /\bsite:\s*\.(\w+)\s*$/.exec(call.args)?.[1]);
      assert.ok(name, file + ' missing named site at ' + source.slice(0, call.start).split('\n').length);
      assert.ok(Object.hasOwn(registry.names, name), 'unallocated refusal site ' + name);
      const id = registry.names[name], row = registry.sites[id];
      const siteFile = relocated.has(name) ? relocated.get(name) : row[0];
      assert.equal(siteFile, file, 'wrong source file for ' + name);
      assert.ok(!forwarded.has(id) && !Object.hasOwn(sites, id), 'reused refusal site ' + name);
      sites[id] = row;
    }
  }
  // A moved refusal keeps its issued decoder coordinates. The current source
  // still has to contain exactly one use at the declared destination.
  for (const [name, file] of relocated) {
    const id = registry.names[name];
    assert.ok(registry.sites[id] && !forwarded.has(id) && Object.hasOwn(sites, id) &&
      registry.sites[id][0] !== file, 'invalid relocation for ' + name);
  }
  const expectedPassThrough = new Map();
  for (const [id, suffix] of forwarded) {
    const row = registry.sites[id], [file] = row;
    assert.ok(Object.entries(registry.names).some(([name, value]) =>
      value === id && name.toLowerCase().endsWith(suffix.toLowerCase())));
    expectedPassThrough.set(file, (expectedPassThrough.get(file) ?? 0) + 1);
    sites[id] = row;
  }
  assert.deepEqual(passThrough, expectedPassThrough, 'caller-site forwarders changed');
  // Retired branches keep their issued IDs so historical receipts decode.
  for (const name of registry.retired ?? []) {
    assert.ok(Object.hasOwn(registry.names, name), 'unknown retired refusal site ' + name);
    const id = registry.names[name];
    assert.ok(!Object.hasOwn(sites, id), 'retired refusal site still present or listed twice: ' + name);
    sites[id] = registry.sites[id];
  }
  return sites;
}

function main([file, name, extra]) {
  assert.ok(!extra && (file === '--sync' ? !name : file && name),
    'Usage: node scripts/allocate-refusal-site.mjs FILE.swift NAME | --sync');
  if (file !== '--sync') assert.ok(readSwiftSources().has(file), 'unknown Swift source ' + file);
  const lock = new URL('../.dev/refusal-site-allocation.lock/', import.meta.url);
  mkdirSync(new URL('../.dev/', import.meta.url), { recursive: true });
  mkdirSync(lock);
  try {
    const registry = JSON.parse(readFileSync(registryURL, 'utf8'));
    const updated = file === '--sync' ? registry : allocateRefusalSite(registry, file, name);
    validateAllocations(updated);
    writeConstants(updated);
    if (name) console.log(name + ' = ' + updated.names[name]);
  } finally {
    rmdirSync(lock);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2));
}
