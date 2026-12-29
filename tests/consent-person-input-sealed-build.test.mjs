import { consentHostInputs } from '../bench/consent-host-source.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macCommandSkip } from './requirements.mjs';
import { helperCompileArgs, helperSettingsFlags } from '../plugins/sleight/lib/direct-browser/host-cache.mjs';
import { swiftModuleCache } from '../bench/swift-cache.mjs';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';

test('the complete sealed Swift consent helper compiles optimized without launching it', { skip: macCommandSkip('xcrun') }, t => {
  const dir = registerTemp(t, trackTemp(mkdtempSync(join(tmpdir(), 'sleight-consent-build-'))));
  const sources = consentHostInputs(dir);
  const sealed = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/SealedSettings.swift', import.meta.url), 'utf8');
  writeFileSync(sources[0], sealed + '\n' + readFileSync(sources[0], 'utf8'));
  const built = cachedSwiftc('/usr/bin/xcrun', helperCompileArgs('consent-host', { sources, settingsFlags: helperSettingsFlags(true), binary: join(dir, 'consent-host'), moduleCache: swiftModuleCache() }), { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assertChildStatus(built, 0, built.stderr);
});
