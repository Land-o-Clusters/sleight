// node bench/guard-replay.mjs <neonguard1 directory> <study plugin root>
// Keep the original script reader's scope. No command or transcript text is
// executed or printed. Disk metadata and scoped script reads are live inputs.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { preapprovedWriteTarget } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { shellLaunchDenied } from '../plugins/sleight/hooks/shell-guard.mjs';

const [, , corpus, plugin] = process.argv;
if (!corpus || !plugin) throw new Error('Expected corpus directory and study plugin root');
const load = name => JSON.parse(readFileSync(join(corpus, name), 'utf8'));
const home = homedir();
const host = {
  platform: 'darwin', pluginRoot: resolve(plugin), home,
  getHome: async () => home,
  getConfigDir: async () => process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
  stat: async path => {
    const info = lstatSync(path);
    const kind = info.isDirectory() ? 'dir' : info.isFile() ? 'file' : info.isSymbolicLink() ? 'symlink' : 'other';
    return { kind, size: info.size, realPath: realpathSync(path) };
  },
  read: async path => readFileSync(path, 'utf8'),
};

const refusals = load('replayed-refusals.json').filter(row => row.isError && !row.broadOnly);
const candidates = load('candidates-20.json');
const writes = [], focus = [], allFocus = [];
let focusCount = 0;
async function replay({ tool, input, cwd = home, refusalText }, id) {
  const event = { ...input, tool };
  if (await preapprovedWriteTarget(event, { ...host, cwd: cwd || home })) writes.push(id);
  const denied = shellLaunchDenied({ ...event, cwd: cwd || home, home, platform: host.platform });
  if (denied) allFocus.push(id);
  if (refusalText?.includes('shell guard for this turn')) {
    focusCount++;
    if (denied) focus.push(id);
  }
}
for (const row of refusals) await replay(row, row.id);
for (const [index, row] of candidates.entries()) await replay(row, 'C' + (index + 1));

// R598 is a policy hit. Report the three guard-development scripts affected
// by removing the binding exception separately from the original six.
const prior = new Set(['R202', 'R203', 'R266', 'R267', 'R268', 'R271']);
const accepted = new Set(['R105', 'R108', 'R272']);
const acceptedAdditions = writes.filter(id => accepted.has(id));
const added = writes.filter(id => !prior.has(id) && !accepted.has(id));
const falseFocus = focus.filter(id => id !== 'R598');
console.log(JSON.stringify({
  refusals: refusals.length, candidates: candidates.length, focusCount,
  falseWrites: writes.length, writes, acceptedAdditions, added, falseFocus: falseFocus.length, focus,
  allFocusHits: allFocus.length, allFocus: process.argv.includes('--focus-ids') ? allFocus : undefined,
}));
if (refusals.length !== 708 || candidates.length !== 50345 || focusCount !== 13 ||
    added.length || falseFocus.length || !focus.includes('R598')) process.exitCode = 1;
