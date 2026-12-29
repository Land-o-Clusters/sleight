import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export function checkedOffspaceTool(tools, name, hashes) {
  const path = join(tools, name), stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || realpathSync(path) !== path) throw Error('TOOL_UNSAFE');
  hashes[name] = createHash('sha256').update(readFileSync(path)).digest('hex');
  return path;
}
