// D62 source census. node scripts/ggate-census.mjs <repo> <commit>
// Counts are line/rule matches. The lane report records the actual owners.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const native = 'plugins/sleight/lib/mac-driver/native';
const rules = [
  ['raw:postToPid', /\bpostToPid\b/], ['raw:hidTap', /\bpost\s*\(\s*tap\s*:/],
  ['raw:AXSet', /\bAXUIElementSetAttributeValue\b/], ['raw:AXPerform', /\bAXUIElementPerformAction\b/],
  ['raw:activate', /\.activate\((options|from):/], ['raw:launch', /openApplication\(|NSWorkspace\.(shared\.)?open\(/],
  ['indirect', /#selector\(|\.method\(for:|unsafeBitCast\([^)]*@convention|\bdlsym\(|\bperform\(#selector|NSAppleScript|\bAESend|\bProcess\(\)|IOHIDPostEvent|CGEventPost|postToPSN|AXUIElementPostKeyboardEvent|CGDisplayMoveCursorToPoint/],
  ['raw:warp', /\bCGWarpMouseCursorPosition\(/],
  ['sink', /\bDriverInputSink\.(post|postHID|set|perform)\(/],
  ['gate', /\bDriverGate\.post\(/],
  ['semantic:set', /\b(semantic|semantics|access|system)\.(set|perform)\(/],
  ['ax:write', /\baccess\.write\(/], ['ax:act', /\baccess\.act\(/], ['ax:release', /\baccess\.release\(/],
  ['registry', /\b(registry|release|inputRelease\??)\.(?:post|runLegacyDispatch)\("|\bregistry\.(?:post|runLegacyDispatch)\(lane/],
  ['pointer:post', /\b(prepared|move)\.post\(/], ['pointer:release', /\bprepared\.release\(/],
  ['pointer:dispatch', /\bcontext\.dispatch\b|\bdispatch\(release, beforeSend, send\)|try beforeSend\?\(\); try send\(\)/],
  ['activation', /\bpostActivation\(\)|\btry activate\(pid\)|\btry deactivate\(/],
  ['releaseEvent', /\bpostReleaseEvent\b/],
  ['ticket', /\bcheckInputTicket\(|\bactivationTicket\(\)/], ['admit', /\badmitInput\(\)/],
];
const strip = source => source.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
  .split('\n').map(line => line.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/, ''));
export function nativeInputRows(file, body) {
  const rows = [], rawLines = body.split('\n');
  let context = '', replacement = '';
  for (const [index, line] of strip(body).entries()) {
    context = /\bfunc\s+([A-Za-z_]\w*)/.exec(line)?.[1] ?? context;
    if (file === 'DriverCrossWindow.swift') replacement = /\b(setRange|setText):\s*\{/.exec(line)?.[1] ?? replacement;
    for (const [kind, pattern] of rules) {
      const text = kind === 'registry' ? rawLines[index].replace(/\/\/.*$/, '') : line;
      if (!pattern.test(text)) continue;
      rows.push({ file, line: index + 1, kind, context: kind === 'semantic:set' && replacement ? replacement : context });
    }
  }
  return rows;
}

export function effectsOutsideGate(rows) {
  return rows.filter(({ file, kind }) => file !== 'DriverGate.swift' &&
    (kind.startsWith('raw:') || ['indirect', 'sink', 'semantic:set'].includes(kind)));
}

function isMain() {
  if (!import.meta.url.startsWith('file:') || !process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMain()) {
  const [repo, commit, mode, ...extra] = process.argv.slice(2);
  if (!repo || !commit || commit.startsWith('-') || mode && mode !== '--assert-gated' || extra.length) {
    throw Error('Expected <repo> <commit> [--assert-gated]');
  }
  const git = (...args) => execFileSync('/usr/bin/git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const names = git('ls-tree', '-r', '--name-only', commit, '--', native).split('\n').filter(path => path.endsWith('.swift'));
  const rows = names.flatMap(file => nativeInputRows(file.split('/').at(-1), git('show', `${commit}:${file}`)));
  const counts = {};
  for (const { file, line, kind, context } of rows) {
    console.log(`${file}:${line}\t${kind}\t${context}`);
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  const outside = effectsOutsideGate(rows);
  console.error(JSON.stringify({ ...counts, effectsOutsideGate: outside.length }));
  if (mode && (outside.length || !names.includes(`${native}/DriverGate.swift`))) process.exitCode = 1;
}
