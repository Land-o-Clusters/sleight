#!/usr/bin/env node
import { plan } from './v200/plan.mjs';
import { main } from './v200/queue.mjs';

const [mode, ...args] = process.argv.slice(2);
if (mode !== '--dry-run' && mode !== '--live') {
  throw Error('Supply --dry-run or --live, followed by the Glide smoke arguments.');
}

const targets = new Set(['native-haiku/finder-rename', 'safari-haiku/shipping-link', 'firefox-haiku/handoff']);
const skip = plan({ smoke: true }).map(row => row.kind + '/' + row.task)
  .filter(target => !targets.has(target)).flatMap(target => ['--skip', target]);
process.exitCode = await main([
  ...args, ...mode === '--dry-run' ? [mode] : [], ...skip, '--reason', 'gname1 focused smoke',
], true);
