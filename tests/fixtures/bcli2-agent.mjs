// Offline script agent. Only inherited pipes, no access to a worker or host.
import { closeSync, readFileSync, writeFileSync } from 'node:fs';

const plan = JSON.stringify({ browser: 'firefox', steps: [{ read: 'Done' }] });
const mode = process.argv[2];
if (mode === 'environment' && ('SLEIGHT_APPROVAL_PROMPT' in process.env || 'CLAUDE_CODE_ENTRYPOINT' in process.env))
  process.exitCode = 1;
const hosts = JSON.stringify({ browser: 'firefox', steps: [{ open: 'https://bücher.test/decoy' },
  { ifVisible: 'Done', then: [{ open: ['https://decoy.test@p\u0430y.test/', { newTab: true }] }],
    else: [{ open: 'example.test' }, { open: 'about:blank' }] },
  { waitFor: [{ url: 'https://BÜCHER.test:8443/next' }, 500] },
  { waitFor: { url: ' //bücher.test/next ' } }, { waitFor: { url: ' bare.test/path ' } },
  { waitFor: { url: '/path-only.test' } }, { open: ' https://shop.bücher.test/path ' }] });
const control = { bidi: '\u202e', zero: '\u200b', separator: '\u2028', long: 'x'.repeat(1940) }[mode];
const padded = '{"steps": [ {"read":"Done"},' + '\n'.repeat(120) + '{"read":"Other"} ], "browser":"firefox"}';
writeFileSync(3, control ? JSON.stringify({ browser: 'firefox', steps: [{ typeText: 'private-canary' + control }] }) :
  mode === 'hosts' ? hosts : mode === 'padded' ? padded : mode === 'twice' ? plan + '\n' + plan :
  mode === 'unsupported' ? JSON.stringify({ browser: 'chrome', steps: [{ typeText: 'x' }] }) : plan);
closeSync(3);
const reply = JSON.parse(readFileSync(4, 'utf8'));
const ok = ['approved', 'padded', 'hosts', 'environment'].includes(mode);
const expected = ok ? /Done/ : mode === 'denied' || control ? /PLAN_REFUSED/ : /INVALID_PLAN/;
if (reply.isError !== !ok || !expected.test(reply.content.map(item => item.text).join('\n'))) process.exitCode = 1;
