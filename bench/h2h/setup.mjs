import { mkdirSync, writeFileSync } from 'node:fs';
import { terminalAncestor } from '../fowl/real-gate.mjs';
import { armPath, pins } from './install.mjs';
import { ready } from './drive.mjs';
import { setupChecks, receipt, identity } from './qualification.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, ...checks] = process.argv.slice(2);
  if (!Object.hasOwn(pins, name) || name === 'chrome-devtools') throw Error('Expected one main-track arm');
  if (!checks.length) console.log('After owner qualification in Terminal, attest only completed checks:\n' +
    ['node bench/h2h/setup.mjs', name, ...setupChecks(name)].join(' '));
  else {
    if (!terminalAncestor() || JSON.stringify(checks) !== JSON.stringify(setupChecks(name))) throw Error('H2H_SETUP_INCOMPLETE');
    ready(name, { setup: true });
    mkdirSync(armPath(name), { recursive: true, mode: 0o700 });
    writeFileSync(receipt(name), JSON.stringify(identity(name)), { mode: 0o600, flag: 'wx' });
    console.log(receipt(name));
  }
}
