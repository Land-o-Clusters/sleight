// Synchronous descriptor planning, also loaded by the pinned runner through require().
import { join } from 'node:path';

export function benchmarkApprovalServer({ repo, race, browserOnly = false, suite = 'world', taskIds = [], ownerPresent = false, env = {} }) {
  return { command: join(repo, 'bench/approval-server.sh'), args: [
    ...race ? ['--race', race, ...browserOnly ? ['--browser-only'] : []] : ['--suite', suite, '--tasks', JSON.stringify(taskIds), ...ownerPresent ? ['--owner-present'] : []]], env };
}
