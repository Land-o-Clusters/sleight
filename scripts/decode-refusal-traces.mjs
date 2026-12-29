#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { decodeRefusalSite } from '../plugins/sleight/lib/mac-driver/refusal-site-ids.mjs';

const fields = new Map([
  ['ax-refusal', ['site']], ['ax-compare', ['site']],
  ['click-focus-fault', ['failureSite', 'cleanupSite']], ['verify-after', ['site']],
]);
const [bank, extra] = process.argv.slice(2);
if (!bank || extra) throw Error('Usage: node scripts/decode-refusal-traces.mjs TRACE_BANK');

const root = resolve(bank), counts = new Map(), ids = new Set();
let files = 0, failures = 0;
function scan(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) scan(path);
    if (!entry.isFile() || !/^trace-\d+\.jsonl$/.test(entry.name)) continue;
    files++;
    const lines = readFileSync(path, 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      const { direction, msg } = JSON.parse(line);
      const keys = fields.get(msg?.event);
      if (direction !== 'native-input' || !keys) continue;
      for (const key of keys) {
        const id = msg[key];
        if (id === 0 && (msg.event === 'click-focus-fault' || msg.event === 'verify-after')) continue;
        const count = counts.get(msg.event) ?? { total: 0, decoded: 0 };
        count.total++;
        if (decodeRefusalSite(id)) {
          ids.add(id);
          count.decoded++;
        } else {
          failures++;
          console.error(relative(root, path) + ':' + (index + 1) + ' unresolved ' + msg.event + ' ' + key);
        }
        counts.set(msg.event, count);
      }
    }
  }
}
scan(root);
for (const [event, { total, decoded }] of counts) console.log(event + ' ' + decoded + '/' + total + ' decoded');
console.log(files + ' trace files, ' + ids.size + ' distinct site IDs, ' + failures + ' unresolved');
process.exitCode = failures || !counts.has('ax-refusal') ? 1 : 0;
