// Original sleight policy, not a model tool. Integration must supply trusted BP2-1
// authorization and the scoped adapter; no clipboard/native fallback is granted here.
export const authorityKeys = ['browserIncarnation', 'brokerEpoch', 'clientSession', 'turn',
  'leaseGeneration', 'target', 'frame', 'document', 'origin'];
export const sameAuthority = (a, b) => authorityKeys.every(k => a?.[k] !== undefined && a[k] === b?.[k]);

export async function bounded(work, ms) {
  let timer;
  try { return await Promise.race([Promise.resolve().then(work), new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('deadline')), ms);
  })]); } finally { clearTimeout(timer); }
}

