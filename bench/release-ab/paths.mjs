import { isAbsolute, join, normalize } from 'node:path';

// Private launch scripts supply their workspace; importing a scorer reads no host paths.
export function worktreePath(...parts) {
  const root = process.env.SLEIGHT_RELEASE_WORKTREE_ROOT;
  if (!root || !isAbsolute(root) || normalize(root) !== root) throw Error('SLEIGHT_RELEASE_WORKTREE_ROOT_REQUIRED');
  return join(root, ...parts);
}
