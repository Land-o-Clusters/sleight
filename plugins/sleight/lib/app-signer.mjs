// The signer `allow add` saves with an app, measured with Apple's codesign, so the command needs no compiled helper. The
// rules are the driver's (mac-driver/native/DriverAppLaunch.swift): a strict check of every architecture and nested bundle,
// the signed identifier, and one of three signing authorities. The folder and team rules are the shared ones.
import { execFile } from 'node:child_process';
import { launchTeam, savedLaunchAllowed } from './mac-driver/launch-approval.mjs';

const AUTHORITIES = [['apple', 'anchor apple'],
  ['app-store', 'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.9] exists'],
  ['developer-id', 'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists']];
const codesign = args => new Promise(resolve => execFile('/usr/bin/codesign', args,
  { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 1 << 20, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } },
  (error, _stdout, stderr) => resolve({ status: error ? error.code ?? 1 : 0, stderr })));

/** 'apple' or the signing team of the app at `path`, or undefined when anything about it can't be verified. */
export async function measuredSigner({ id, path }, { run = codesign, home } = {}) {
  if (typeof path !== 'string' ||
      (await run(['--verify', '--strict', '--deep', '--all-architectures', '--', path])).status !== 0) return undefined;
  const shown = await run(['-dvvv', '--', path]);
  const field = name => new RegExp('^' + name + '=(.*)$', 'm').exec(String(shown.stderr))?.[1].trim();
  const team = field('TeamIdentifier');
  if (shown.status !== 0 || field('Identifier') !== id || !team) return undefined;
  let signingAuthority;
  for (const [name, requirement] of AUTHORITIES) {
    if (!signingAuthority && (await run(['--verify', '-R=' + requirement, '--', path])).status === 0) signingAuthority = name;
  }
  const card = { path, identity: { path, signingAuthority, teamIdentifier: team === 'not set' ? '' : team } };
  return savedLaunchAllowed(card, home) ? launchTeam(card) : undefined;
}
