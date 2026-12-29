import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseModule } from '../plugins/sleight/vendor/meriyah/dist/meriyah.min.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

function supplied(t, runtime) {
  const home = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-options-')));
  const config = join(home, 'plugins/cache/openai-bundled/unified-computer-use/1.0');
  mkdirSync(config, { recursive: true });
  const fixture = name => fileURLToPath(new URL('fixtures/' + name + '.mjs', import.meta.url));
  writeFileSync(join(config, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: {
    command: process.execPath, args: [fixture('handshake-engine')],
  } } }));
  const child = spawnSync(process.execPath, [fixture('relay-options'), join(home, 'leases')], {
    input: '', encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home,
      SLEIGHT_RUNTIME: runtime, SLEIGHT_TURBO: '0', SLEIGHT_SURFACES: 'computer', SLEIGHT_HAND: '0' },
  });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stderr.match(/^relay-options (.+)$/m)?.[1]);
}

test('every relay option has a launcher or a reviewed relay default', t => {
  const glide = supplied(t, 'own'), engine = supplied(t, 'engine');
  const suppliedKeys = new Set([...glide, ...engine]);
  const only = (keys, other) => keys.filter(k => !other.includes(k)).sort();
  assert.deepEqual(only(glide, engine), [
    // Glide owns its driver, lease lifetime, docs and per-session approvals.
    'nativeMac nativeSession closeInputLease documentationTrust glideTerminalAllowed notificationApproval onTypedAppApproval simFocusNote',
    // Its menu host owns cues, stage events, Stop, and native notices.
    'glideCues menuHost onGlideStop onStageTurnEnd onStageTurnStop stageProducerEnabled takeNotices wording',
  ].join(' ').split(' ').sort());
  assert.deepEqual(only(engine, glide), [
    // External engine startup, update, Stop and lease-fault collection.
    'sessionId runtimeNotice startupCache engineChanged prepareEngine beginStop onLeaseFault onStopReported staleHelperCheck',
    // Engine JS guard, action records, first-call and result shaping.
    'guardMode guardTiming guardLightReturn actionLog outcomes firstCallBatch openFast rs',
    // Engine probes, text writes and approval storage. Glide uses its own driver and app card.
    'diagnoseRead elementVisibility windowIdentity prepareTextWrite settleTextWrite alwaysAllow',
    // Engine clipboard helper and predictive hand. Glide uses native input and the menu host.
    'clipboardHelper clipboardMode hand pauseHost',
    // Change review is the engine's alone, with sleight's card for a host that can't ask.
    'reviewCard',
  ].join(' ').split(' ').sort());
  const reviewed = [
    // Environment switches read inside the relay.
    'desktopTurns rulesFirst workflowDocs routedStopNotice prompt openShot closeReadSkip engineBrowserOpen',
    // Always on. Tests turn them off to reach the fallback or to leave out a screenshot.
    'ck3 openAutoShot',
    // Clocks, deadlines, retry delays and wait functions with production defaults.
    'menuContinuationTimeoutMs tabLandingMs tabLandingIntervalMs clock stopGraceMs restartTimeoutMs handoffTimeoutMs now helperCrashJitterMs chromeSettleMs chromeSettleIntervalMs chromeSettleSleep launchSettleSleep launchReread openShotTimeoutMs',
    // Production adapters default in the relay. Tests substitute inert implementations.
    'handoffUi receiptWriter stderr clipboardIO ownHostPid ownHostLine runningProbe',
    // Other launch modes (Windows and shell).
    'nativeWindows panelOnly resolveApprovalApp ask paymentCardHoldMs',
  ].join(' ').split(' ');
  const options = parseModule(createRelay.toString(), { next: true }).body[0].params[0].properties;
  assert.deepEqual(options.map(p => p.key.name).filter(key => !suppliedKeys.has(key) && !reviewed.includes(key)), []);
  for (const key of ['inspectInput', 'webBrowser', 'receipts', 'stateReview', 'traceCode'])
    assert.ok(glide.includes(key) && engine.includes(key), key + ' must reach both engines');
});
