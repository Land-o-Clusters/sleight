import { after } from 'node:test';
import { launchTestChromium } from './chromium-isolated.mjs';

// Each importing test file gets its own module instance. Launch lazily so an opted-out file starts nothing.
// Tests own contexts, cookies, service workers and pages; the file owns the browser process.
export function fileBrowser(chromium, options, { launch = launchTestChromium, teardown = after } = {}) {
  let pending;
  teardown(async () => { if (pending) await (await pending).close(); });
  return () => pending ??= launch(chromium, options);
}
