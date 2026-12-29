import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Old banks stopped on fixture errors. Seed that historical persisted shape
// after a genuine cancel, so migration tests do not reintroduce that behavior.
export function legacyStop(out, cause) {
  const bank = join(out, 'bank.json'), state = JSON.parse(readFileSync(bank));
  state.stop.cause = cause;
  const event = state.history.findLast(event => event.type === 'stop');
  event.cause = cause;
  writeFileSync(bank, JSON.stringify(state));
  for (const path of [join(out, 'stop.json'), join(out, state.stop.step, 'stop.json')])
    writeFileSync(path, JSON.stringify(state.stop));
}
