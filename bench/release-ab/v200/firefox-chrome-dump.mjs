// gopen5: read-only role dump of a bench-profile Firefox window's chrome (no titles, no page content).
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkBrowserOwner, launchRealBrowser, realBrowserPlan } from '../../fowl/real-browser.mjs';

const dump = process.argv[2];
if (!dump) throw Error('usage: firefox-chrome-dump.mjs DUMP_SWIFT');
const plan = realBrowserPlan({ browser: 'firefox', round: 'gopen5-dump-' + randomUUID() });
const owned = await launchRealBrowser(plan);
try {
  await checkBrowserOwner(plan, { ownedPid: owned.pid });
  await new Promise(resolve => setTimeout(resolve, 1500));
  process.stdout.write(execFileSync('/usr/bin/swift', [dump, String(owned.pid)], { encoding: 'utf8', timeout: 60000 }));
} finally { await owned.stop(); }
void fileURLToPath;
