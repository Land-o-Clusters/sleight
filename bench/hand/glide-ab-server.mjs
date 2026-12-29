// Private benchmark launcher, using the production reader, client and host build.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { handSetting, useHandSettingsPathForBench } from '../../plugins/sleight/lib/hand/settings.mjs';
import { writeHandSetting } from '../../plugins/sleight/lib/hand/command.mjs';
import { createHandClient } from '../../plugins/sleight/lib/hand/client.mjs';
import { prepareHandHost } from '../../plugins/sleight/lib/direct-browser/host.mjs';
import { createCursorEvents } from '../../plugins/sleight/lib/hand/events.mjs';
import { replayApprovalStorage } from '../replay/server.mjs';
import { ownedHostCollection } from './check4-server.mjs';
import { loadHandBench } from './glide-ab-config.mjs';
import { useDarwinSettingsRootForBench } from '../../plugins/sleight/lib/platform/paths.mjs';

export function privateHandOptions(config) {
  const env = { SLEIGHT_RUNTIME: 'own' };
  return { env, setting: () => handSetting({ env, platform: 'darwin', path: config.hand }),
    setHand: async enabled => writeHandSetting({ enabled }, { path: config.hand }),
    watch: () => undefined, cursorPicker: null, permissions: null, usage: null };
}
export async function launchHandBench(path, options = {}) {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const config = loadHandBench(path, { suite: 'world', arm: 'sleight', task: data.task, runs: 1, auth: 'login', ownerAway: true });
  const restoreSettings = useDarwinSettingsRootForBench(dirname(config.hand));
  let restoreHand;
  try { restoreHand = useHandSettingsPathForBench(config.hand); }
  catch (error) { restoreSettings(); throw error; }
  const previous = Object.fromEntries(['SLEIGHT_HAND', 'SLEIGHT_RUNTIME', 'SLEIGHT_TURBO'].map(key => [key, process.env[key]]));
  Object.assign(process.env, { SLEIGHT_HAND: config.cursorArm === 'ring' ? '1' : '0', SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0' });
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true; restoreHand(); restoreSettings();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
  try { return await launchPrivateHandBench(path, config, { ...options, restore }); }
  catch (error) { restore(); throw error; }
}
async function launchPrivateHandBench(path, config, { launch, lifecycle = process, prepare = prepareHandHost, restore } = {}) {
  const directory = join(dirname(path), 'servers'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const receipt = join(directory, `${process.pid}.json`), policy = privateHandOptions(config);
  const state = { setting: policy.setting(), frames: 0, starts: [], collected: false, hosts: [] };
  const publish = () => { writeFileSync(receipt + '.next', JSON.stringify(state), { mode: 0o600 }); renameSync(receipt + '.next', receipt); };
  publish();
  const collection = ownedHostCollection({ receipt: row => { Object.assign(state, row); publish(); }, exit: lifecycle.exit.bind(lifecycle) });
  const client = createHandClient({ ...policy, prepare: async opts => {
    const ready = await prepare({ ...opts, recipe: 'optimized' });
    if (ready.status !== 'ready') return ready;
    return { ...ready, spawn: options => {
      const child = ready.spawn(options); state.starts.push(options); publish(); collection.track(child);
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = (...args) => {
        // Count only acts sent down the actual pipe, without retaining positions or content.
        try { if (JSON.parse(String(args[0])).hand === 'act') state.frames++; } catch {}
        return write(...args);
      };
      return child;
    } };
  } });
  const cursor = createCursorEvents({ env: policy.env, setting: policy.setting });
  cursor.connectHost(client);
  let owner, initialization, closing;
  const shutdown = code => closing ??= (async () => {
    try { await initialization?.catch(() => {}); await owner?.close(); await cursor.close(); }
    finally {
      client.close();
      try { await collection.shutdown(code); } finally { restore(); }
    }
  })();
  lifecycle.exit = code => { void shutdown(code); };
  lifecycle.stdin.once('end', () => { void shutdown(0); });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) lifecycle.once(signal, () => { void shutdown(130); });
  process.env.SLEIGHT_RUNTIME = 'own'; process.env.SLEIGHT_TURBO = '0';
  const { run } = await import('../../plugins/sleight/lib/launch.mjs');
  try {
    initialization = (launch ?? run)({ approvalStorage: replayApprovalStorage, paymentCardFactory: () => undefined,
      runRetentionOptions: { root: join(dirname(path), 'runs') },
      ownRuntimeOptions: { relayOptions: { runtimeHandClient: client, cursor } } });
    owner = await initialization;
    return { owner, close: shutdown };
  }
  catch (error) { process.stderr.write(`${error.message}\n`); await shutdown(1); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) throw Error('HAND_BENCH_CONFIG_REQUIRED');
  await launchHandBench(resolve(process.argv[2]));
}
