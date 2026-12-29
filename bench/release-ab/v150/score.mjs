// Offline release scoring. No runner is imported or launched.
import { resolve } from 'node:path';
import { worktreePath } from '../paths.mjs';
import { scoreFinishedBank, printScore, releaseStatus, printReleaseStatus } from './rerun.mjs';
try {
  const args = process.argv.slice(2), status = args[0] === '--release-status';
  if (status) args.shift();
  if (args.length > 2 || args.some(arg => arg.startsWith('--'))) throw Error('Usage: score.mjs [--release-status] [BANK_DIRECTORY [PINNED_B_WORKTREE]]');
  const out = resolve(args[0] || worktreePath('race-1017/validation-150b'));
  const root = resolve(args[1] || worktreePath('b160'));
  const result = status ? await releaseStatus(out, root) : await scoreFinishedBank(out, root);
  if (status) printReleaseStatus(result); else printScore(result);
  process.exitCode = result.exitCode;
} catch (error) { console.error(`RELEASE BLOCKED: ${error.message}`); process.exitCode = 2; }
