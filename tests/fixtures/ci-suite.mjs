import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tierFiles } from '../../scripts/test-tiers.mjs';

export function ciTestFiles(root = process.cwd()) {
  const script = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.test;
  const tier = script.match(/^node scripts\/test-tiers\.mjs (\w+)$/);
  if (tier) return tierFiles(tier[1], root);
  const [command, runner, ...selectors] = script.split(/\s+/);
  if (command !== 'node' || runner !== '--test') throw Error('unsupported CI test command');
  return [...new Set(selectors.flatMap(selector => {
    if (/^--test-concurrency=\d+$/.test(selector)) return [];
    const match = selector.match(/^([\w/-]+)\/\*\.test\.mjs$/);
    if (!match) throw Error('unsupported CI test selector: ' + selector);
    return readdirSync(join(root, match[1])).filter(file => file.endsWith('.test.mjs')).sort()
      .map(file => match[1] + '/' + file);
  }))];
}
