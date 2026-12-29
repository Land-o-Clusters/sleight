// Measurement-only preload. Count real child API calls, including generated and mutated sources
// that bypass cachedSwiftc. Preserve promisify(execFile)'s custom return shape.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { census, startLaunch } from '../../bench/swift-receipt.mjs';
const root = process.env.NODE_TEST_SWIFT_CENSUS_ROOT;
if (root) {
  census({ kind: 'process' });
  for (const method of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    const original = cp[method];
    const record = (command, args = [], options) => {
      if (!Array.isArray(args)) return;
      let tool = basename(String(command)), recipe = [...args];
      if (tool === 'nice') { tool = basename(recipe[2] ?? ''); recipe = recipe.slice(3); }
      if (tool === 'xcrun') tool = recipe.shift();
      if (tool !== 'swiftc' || recipe.includes('--version') || recipe.includes('-version')) return;
      return startLaunch(method, command, args, options);
    };
    const wrap = fn => function(...argv) {
      const finish = record(...argv);
      if (!finish) return fn.apply(this, argv);
      try {
        const result = fn.apply(this, argv);
        if (method === 'execFileSync') finish(0);
        else if (method === 'spawnSync') finish(result.status, result.signal, result.error);
        else (result.child ?? result).once('close', (code, signal) => finish(code, signal));
        return result;
      } catch (error) {
        finish(error.status, error.signal, error);
        throw error;
      }
    };
    const wrapped = wrap(original);
    if (original[promisify.custom]) wrapped[promisify.custom] = wrap(original[promisify.custom]);
    cp[method] = wrapped;
  }
  syncBuiltinESMExports();
}
