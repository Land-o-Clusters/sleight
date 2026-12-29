import { execFileSync } from 'node:child_process';

export const bundle = { Finder: 'com.apple.finder', TextEdit: 'com.apple.TextEdit', Safari: 'com.apple.Safari', Firefox: 'org.mozilla.firefox' };

export const coordinate = /^\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*$/;
export function point(value, target, relative = false) {
  const b = target.bounds;
  const xy = typeof value === 'string' ? coordinate.exec(value)?.slice(1).map(Number) : value;
  if (!Array.isArray(xy) || xy.length !== 2 || !xy.every(Number.isFinite) ||
      !b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) throw Error('Missing fixture coordinates');
  const x = xy[0] + (relative ? b.x : 0), y = xy[1] + (relative ? b.y : 0);
  if (!(x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height))
    throw Error('Point outside fixture');
  target.validate?.([x, y]);
}

// Only the driver chooses this executable. Recheck the current front process,
// window number, frame and AX hit immediately before forwarding a point.
export function liveTarget(app) {
  const { pid, windowId, title, bounds, document } = JSON.parse(process.env.H2H_TARGET);
  const check = process.env.H2H_CHECK;
  if (!check || !Number.isSafeInteger(pid) || !Number.isSafeInteger(windowId) || !bounds)
    throw Error('H2H_TARGET_REQUIRED');
  delete process.env.H2H_TARGET;
  delete process.env.H2H_CHECK;
  return { app, bundle: bundle[app], pid, windowId, title, bounds, document, validate(coordinate) {
    try {
      execFileSync(check, [], { input: JSON.stringify({ name: 'validate', app, pid, windowId, coordinate, bounds }),
        timeout: 5000, killSignal: 'SIGKILL', env: {}, stdio: ['pipe', 'ignore', 'ignore'] });
    } catch { throw Error('Fixture hit test failed'); }
  } };
}
