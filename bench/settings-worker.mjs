// The parent supplies its private bank over argv, never an inherited environment override.
import { useDarwinSettingsRootForBench } from '../plugins/sleight/lib/platform/paths.mjs';
import { isMainModule } from '../plugins/sleight/lib/main-module.mjs';

export async function startBenchmarkWorker(root, { channel = process, start } = {}) {
  const restore = useDarwinSettingsRootForBench(root);
  try {
    const worker = await (start ?? (await import('../plugins/sleight/lib/direct-browser/worker.mjs')).startInstalledV3Worker)({ channel });
    worker.closed.then(restore, restore);
    return worker;
  } catch (error) { restore(); throw error; }
}

if (isMainModule(import.meta.url) && process.send) {
  startBenchmarkWorker(process.argv[2]).catch(async error => {
    const { unavailableFrame } = await import('../plugins/sleight/lib/direct-browser/worker.mjs');
    if (process.connected) { process.send(unavailableFrame(error)); process.disconnect(); }
  });
}
