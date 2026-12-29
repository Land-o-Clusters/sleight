import { NativeIndex } from '../../plugins/sleight/lib/mac-driver/row-space.mjs';

// Older fixtures inspect the mutated request and call a completion after delivery.
export function assertCurrent(state, method, params, cell, origin) {
  const resolved = state.resolveAction(method, params, cell, origin);
  if (!resolved) return;
  params.readId = resolved.readId;
  if (params.args) params.args = resolved.nativeArgs;
  if (params.target !== undefined) params.target = resolved.nativeTarget;
  return Object.assign(() => {}, { resolved, notices: [], targets: resolved.targets.map(t => NativeIndex.number(t.nativeIndex)) });
}
