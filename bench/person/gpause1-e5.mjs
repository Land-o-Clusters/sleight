import { plan } from '../release-ab/v200/plan.mjs';
import { access, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
const option = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
const away = option('--owner-away-file'), out = option('--out');
const native = args.includes('--native'), dry = args.includes('--dry-run');
if (!away || !out || (!out.startsWith('/private/tmp/') || resolve(out) !== out)) throw Error('OWNER_AWAY_AND_PRIVATE_OUT_REQUIRED');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const keep = row => row.kind === 'native-haiku' && !row.task.startsWith('finder-');
const skip = plan({ smoke: true }).filter(row => native ? !keep(row) : row.kind === 'native-haiku' && row.task.startsWith('finder-'));
const command = [join(root, 'bench/release-ab/glide-smoke.mjs'), '--untimed', '--owner-away-file', away, '--out', out, '--candidate-root', root,
  ...skip.flatMap(row => ['--skip', `${row.kind}/${row.task}`]), '--reason', native ? 'GPAUSE1 native person-signal gate only' : 'Existing Finder fixture failures, FINDERH1'];
if (args.includes('--resume')) {
  command.splice(1, 0, '--resume');
  // A resume uses the original bank's explicit skips.
  command.splice(command.indexOf('--skip'));
}
if (dry) { process.stdout.write(JSON.stringify({ nativeSlots: native ? 8 : 57, command: [process.execPath, ...command] }) + '\n'); process.exit(0); }
await access(away);
try { await access('/tmp/sleight-hold'); throw Error('HOLD_ACTIVE'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
const config = await mkdtemp('/tmp/lane-claude-');
await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, command, { cwd: root, env: { ...process.env, CLAUDE_CONFIG_DIR: config }, stdio: 'inherit' });
  const stop = () => child.kill('SIGINT');
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  child.once('error', reject); child.once('exit', code => { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); code === 0 ? resolve() : reject(Error(`E5 exit ${code}`)); });
});
if (native) {
  const files = [];
  const walk = async path => { for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name); if (entry.isDirectory()) await walk(file); else if (/\.jsonl?$|\.log$/.test(file)) files.push(file);
  } };
  await walk(out);
  let pauses = 0, takeovers = 0;
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    pauses += (text.match(/waitedForPersonMs"\s*:\s*[1-9]|Still paused|Paused while the person/g) ?? []).length;
    takeovers += (text.match(/PERSON_TOOK_OVER/g) ?? []).length;
  }
  process.stdout.write(JSON.stringify({ pauses, PERSON_TOOK_OVER: takeovers }) + '\n');
  if (pauses || takeovers) process.exitCode = 1;
}
