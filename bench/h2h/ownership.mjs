import { writeSync } from 'node:fs';

// Only the runner gets fd 3. The CLI, tools and app helpers get their own stdio.
export function track(record) {
  if (process.env.H2H_SUPERVISED === '1') writeSync(3, JSON.stringify(record) + '\n');
}
export function trackApp({ launched, running, pid, bundle, processStartedAtMs, firefox }) {
  if (launched === true && running === false && pid > 0 && processStartedAtMs > 0)
    track({ app: { launched, running, pid, bundle, processStartedAtMs, firefox } });
}

export const supervised = process.env.H2H_SUPERVISED === '1';
export function reportUsage(usd) {
  if (supervised && Number.isFinite(usd) && usd > 0) track({ cost: { usd, source: 'stream' } });
}
