import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cachedSwiftc, swiftModuleCache } from '../../bench/swift-cache.mjs';
import { consentHostInputs, readConsentHostSource } from '../../bench/consent-host-source.mjs';
import { assertChildStatus } from './child-status.mjs';
import { breakStage } from './stage-broken-variants.mjs';

export const stageDumpSource = process.env.CHRET4_BASELINE_SOURCE ?? new URL('../../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url).pathname;

export function buildStageDumpHost(folder, source) {
  const output = join(folder, 'host');
  let compileSource;
  if (process.env.CHRET2_BROKEN_VARIANT || process.env.CHRET4_POINTER_VARIANT) {
    compileSource = join(folder, 'broken.swift');
    const text = readConsentHostSource(source);
    const changed = process.env.CHRET4_POINTER_VARIANT === 'no-pointer-exit-margin' ? text.replace('stagePointRect(world.pointer, 56)', 'stagePointRect(world.pointer, 40)') :
      process.env.CHRET4_POINTER_VARIANT ? text.replace('if pointerBlocked && !badgeApproach', 'if false && pointerBlocked && !badgeApproach') : breakStage(text, process.env.CHRET2_BROKEN_VARIANT);
    assert.notEqual(changed, text, 'production pointer mutation site'); writeFileSync(compileSource, changed);
  }
  if (process.env.CHV2X_STAGE_BROKEN) {
    compileSource = join(folder, 'broken-call.swift');
    const text = readConsentHostSource(source);
    const changes = {
      'pending-hides': ['lastSuccessfulInput == true\n    }', 'pending || lastSuccessfulInput == true\n    }'],
      'timeout-hides': ['// A failure neither clears', 'if result.state == "timeout" { lastSuccessfulInput = true }\n        // A failure neither clears'],
      'expiry-hides': ['lastSuccessfulInput == true\n    }', 'lastSuccessfulInput == true || successfulSampled.isFinite && now - successfulSampled > 1\n    }'],
    };
    const [before, after] = changes[process.env.CHV2X_STAGE_BROKEN];
    assert.ok(text.includes(before)); writeFileSync(compileSource, text.replaceAll(before, after));
  }
  if (process.env.CHV4C_BROKEN) {
    compileSource = join(folder, 'broken-recheck.swift');
    const text = readConsentHostSource(source);
    const changes = {
      'recheck-redraw': ['if wasShown && visible && shown,', 'if false && wasShown && visible && shown,'],
      'dump-assumes-visible': ['perch.receiveVisible(perchEvent(plan), now: time, env: env, visible: panelVisible)', 'perch.receiveVisible(perchEvent(plan), now: time, env: env, visible: perch.shown)'],
      'quiet-hides': ['if monitor.isActive(clock) {', 'if !monitor.isActive(clock) {'],
      'parked-faster-poll': ['asleep || !shown || paused ? 2 : 0.2', 'asleep || !shown || paused ? 0.2 : 0.2'],
      'paused-idle-deadline': ['paused ? nil : lastFrame + (event?.state == "waiting" ? 120 : 20)', 'lastFrame + (event?.state == "waiting" ? 120 : 20)'],
    };
    const [before, after] = changes[process.env.CHV4C_BROKEN];
    assert.ok(text.includes(before)); writeFileSync(compileSource, text.replace(before, after));
  }
  const inputs = compileSource ? [compileSource] : consentHostInputs(folder, source);
  const r = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', swiftModuleCache(), ...inputs, '-o', output], { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assertChildStatus(r, 0, r.stderr);
  return output;
}
