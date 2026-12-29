// Reads bench/fowl/forwarded-flags.txt, the one list of product switches the benchmark arms forward (rounds.sh reads the
// same file in shell). Each row: { name, values, scope }.
import { readFileSync } from 'node:fs';

export const FLAGS_FILE = new URL('./forwarded-flags.txt', import.meta.url);

export function parseFlags(text) {
  return text.split('\n').map(line => line.replace(/#.*/, '').trim()).filter(Boolean).map(line => {
    const [name, values, scope = '', ...rest] = line.split(/\s+/);
    if (!/^[A-Z][A-Z0-9_]*$/.test(name) || !values || rest.length || !['', 'glide', 'glide-row'].includes(scope))
      throw Error(`forwarded-flags.txt: bad row: ${line}`);
    return { name, values, scope };
  });
}

export const FORWARDED_FLAGS = Object.freeze(parseFlags(readFileSync(FLAGS_FILE, 'utf8')));

// rounds.sh forwards a set value when it is nonempty, or when the row accepts any value; this decides what the arm keeps.
export function accepts(flag, value) {
  if (typeof value !== 'string') return false;
  if (flag.values === 'set') return true;
  if (value === '') return false;
  return flag.values === 'nonempty' || flag.values.split('|').includes(value);
}
