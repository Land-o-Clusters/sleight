import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const host = new URL('../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url);
const splitMarker = '// Compile with character-stage.swift.\n';
const stageStart = '// BEGIN NARRATION\n';
const entryStart = 'let arguments = Array(CommandLine.arguments.dropFirst(channelValidationOnly ? 2 : 1))\n';
const stagePath = entry => join(dirname(entry instanceof URL ? fileURLToPath(entry) : entry), 'character-stage.swift');
export const cursorTestFlags = Object.freeze(['-D', 'SLEIGHT_CURSOR_TEST_HOOKS']);

// Instrumented fixtures compile a single source so they can replace declaration
// blocks across both files. Older comparison trees still have a single file.
export function readConsentHostSource(entry = host) {
  const source = readFileSync(entry, 'utf8');
  if (!source.includes(splitMarker)) return source;
  const stage = readFileSync(stagePath(entry), 'utf8');
  const offset = source.indexOf(entryStart);
  if (offset < 0 || !stage.includes(stageStart)) throw Error('Consent host source boundary missing');
  return source.slice(0, offset) + stage + '\n' + source.slice(offset);
}

export function writeConsentHostFixture(path, entry) {
  writeFileSync(path, readConsentHostSource(entry), { mode: 0o600 });
  return path;
}

export function consentHostInputs(directory, entry = host) {
  const main = join(directory, 'main.swift');
  const source = readFileSync(entry, 'utf8');
  writeFileSync(main, source, { mode: 0o600 });
  return source.includes(splitMarker) ? [main, stagePath(entry)] : [main];
}
