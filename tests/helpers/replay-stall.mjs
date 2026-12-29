// Capture the host timer before a test mocks Date and the card timers.
const hostTimer = globalThis.setTimeout;
export async function stallHost(ms) {
  const until = process.hrtime.bigint() + BigInt(ms) * 1_000_000n;
  while (process.hrtime.bigint() < until) {
    await new Promise(resolve => hostTimer(resolve, Number(until - process.hrtime.bigint()) / 1e6));
  }
}
