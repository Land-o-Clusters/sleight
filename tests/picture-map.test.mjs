import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('a failed plain picture leaves the prior read available', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverInputRegistrar.swift', import.meta.url), 'utf8');
  assert.ok(source.includes('defer { if method == "getScreenshot" { core.maps[id] = previousMap } }'));
  assert.ok(source.includes('if method != "getScreenshot", let id = request.params["windowId"] as? String { core.maps.removeValue(forKey: id) }'));
});
