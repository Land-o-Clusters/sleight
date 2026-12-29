// Benchmark-only settings injection. Production settings paths remain fixed.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const RING_TASKS = Object.freeze(['textedit-drag', 'calculator-menu', 'textedit-replace-save']);
export function loadHandBench(path, { suite, arm, task, runs, auth, ownerAway } = {}) {
  if (!path) return undefined;
  if (suite !== 'world' || arm !== 'sleight' || !RING_TASKS.includes(task) || runs !== 1 || auth !== 'login' || !ownerAway)
    throw Error('HAND_BENCH_REQUIRES_ONE_NATIVE_LOGIN_TASK');
  path = resolve(path);
  const stat = lstatSync(path);
  // The live bank uses macOS's shared temp root; offline callers use os.tmpdir().
  const roots = [realpathSync(tmpdir()), ...(process.platform === 'darwin' ? ['/private/tmp'] : [])];
  const temporary = roots.some(root => {
    const child = relative(root, path);
    return child !== '' && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
  });
  if (!temporary || realpathSync(path) !== path || !stat.isFile() || stat.uid !== process.getuid() ||
      (stat.mode & 0o777) !== 0o600 || stat.size > 4096) throw Error('HAND_BENCH_CONFIG_INVALID');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  if (config.schema !== 'sleight.ring-ab-config/1' || config.task !== task ||
      !['ring', 'off'].includes(config.cursorArm) || config.hand !== join(dirname(path), 'hand.json')) throw Error('HAND_BENCH_CONFIG_INVALID');
  return { ...config, configPath: path };
}
export function handBenchDescriptor(config, root) {
  return { command: process.execPath, args: [join(root, 'bench/hand/glide-ab-server.mjs'), config.configPath],
    env: { SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', SLEIGHT_NO_HUB: '1' } };
}
