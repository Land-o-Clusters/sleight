// The words of the Mac card in a T3 Code thread, where a yes lasts for the thread (LAWS D211). The real card code, compiled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';
import { macCommandSkip } from './requirements.mjs';

const source = readFileSync(new URL('../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url), 'utf8');
test('the thread card names the thread, and every other card keeps the session', { skip: macCommandSkip('xcrun') }, t => {
  const app = source.match(/\/\/ BEGIN APP FRAME\n([\s\S]*?)\/\/ END APP FRAME/)?.[1];
  const guard = source.match(/func personChoice\([\s\S]*?\n\}/)?.[0];
  const model = source.slice(source.indexOf('struct AskCard {'), source.indexOf('final class HandoffPanel'));
  assert.ok(app && guard && model);
  const dir = registerTemp(t, trackTemp(mkdtempSync(join(tmpdir(), 'sleight-thread-card-'))));
  const swift = join(dir, 'main.swift'), binary = join(dir, 'fixture');
  writeFileSync(swift, 'import Foundation\nimport CoreFoundation\nlet channelValidationOnly = false\n' + app + guard + '\n' + model + `
let frame: [String: Any] = ["kind": "glide-app", "host": "Claude", "question": "Allow Claude to use TextEdit?", "bundleId": "com.apple.TextEdit", "team": "apple"]
let grant = ["session", "always", "cancel"]
func card(_ change: [String: Any]) -> [String: Any]? {
  guard let card = automaticCard(frame.merging(change) { $1 }, grant) else { return nil }
  return ["detail": card.detail, "labels": card.labels, "choices": card.choices]
}
let banners: [String: Any] = ["kind": "glide-app", "host": "Claude", "notifications": true, "question": "Allow?", "thread": true]
let cards: [String: Any] = ["thread": card(["thread": true]) ?? NSNull(), "session": card([:]) ?? NSNull(),
  "off": card(["thread": false]) ?? NSNull(), "text": card(["thread": "yes"]) ?? NSNull(),
  "extra": card(["thread": true, "scope": "always"]) ?? NSNull(), "banners": automaticCard(banners, grant) == nil ? NSNull() : "shown"]
print(String(data: try! JSONSerialization.data(withJSONObject: cards), encoding: .utf8)!)
`);
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(dir, 'cache'), swift, '-o', binary], { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assertChildStatus(built, 0, built.stderr);
  const ran = spawnSync(binary, [], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
  assertChildStatus(ran, 0, ran.stderr);
  const cards = JSON.parse(ran.stdout);
  assert.deepEqual(cards.thread?.labels, ["Don't allow", 'Allow in this thread', 'Always allow']);
  assert.deepEqual(cards.thread.choices, ['cancel', 'session', 'always']);
  assert.match(cards.thread.detail, /whenever it works in this thread\./);
  assert.doesNotMatch(cards.thread.detail, /session/);
  assert.deepEqual(cards.session.labels, ["Don't allow", 'Allow this session', 'Always allow']);
  assert.match(cards.session.detail, /until this session ends\./);
  assert.doesNotMatch(cards.session.detail, /thread/);
  for (const name of ['off', 'text', 'extra', 'banners']) assert.equal(cards[name], null, name);
});
