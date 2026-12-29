// Only the launcher's own engine is signaled. Shared native services are never stopped.
export async function collectOwnedEngine({ child, closed, graceMs = 2000, forceMs = 2000 }) {
  const signals = [];
  const signal = name => { signals.push(name); child.kill(name); };
  child.stdin.end();
  const gentle = setTimeout(() => signal('SIGTERM'), graceMs);
  const force = setTimeout(() => signal('SIGKILL'), graceMs + forceMs);
  let deadline;
  try {
    const exit = await Promise.race([closed, new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Owned engine exit is unconfirmed')), graceMs + forceMs * 2);
    })]);
    return { ...exit, collected: true, cutOff: signals.length > 0, signals };
  } finally { clearTimeout(gentle); clearTimeout(force); clearTimeout(deadline); }
}

export async function checkedStop({ inFlight, endTurn, collect, release, inspect }) {
  const report = { inFlight, engine: 'unconfirmed', resources: 'unconfirmed', leases: 'unconfirmed' };
  try {
    const ended = await endTurn();
    report.turn = ended ? 'finished' : 'unconfirmed';
    const engine = await collect();
    if (engine?.collected !== true) throw new Error('Owned engine exit is unconfirmed');
    report.engine = engine.cutOff ? 'cut off and collected' : 'exited and collected';
    await release();
    report.leases = 'released and checked';
    const state = await inspect();
    report.resources = state?.ok === true ? 'clear' : 'unconfirmed';
    report.observed = state;
  } catch (error) { report.error = error.message; }
  return report;
}

// Claude, an app or a page may have written this text. It becomes one bounded line and can't pass for the relay's own
// data, all of which needs a brace.
export const quoted = (text, limit) => String(text ?? '').replace(/[\p{C}\p{Zl}\p{Zp}{}]+/gu, ' ').slice(0, limit).trim();

// The command and the pane show this many characters of a report.
const SHOWN = 400;
function toolCounts(inFlight) {
  const counts = new Map();
  for (const call of inFlight) { const name = call.split(': ')[0]; counts.set(name, (counts.get(name) ?? 0) + 1); }
  return quoted([...counts].map(([name, count]) => count > 1 ? `${name} ×${count}` : name).join(', '), 80);
}

function inputText(report) {
  if (report.observed?.glideRelease === 'idle') return 'Glide had no held input.';
  if (report.observed?.glideRelease === 'posted') return 'Glide confirmed it posted releases for its held input.';
  return 'Checked: owned helpers exited, no pressed pointer button or keyboard filter tap was found.';
}

// notice says how the person ends this Stop, where the relay can tell their messages apart. The verdict and that notice
// are always among the characters shown. When something is unconfirmed they come first, ahead of any text sleight
// didn't write, and calls are only counted: a title could read as sleight's own reassurance.
export function stopText(report, notice) {
  const { inFlight } = report;
  const engine = `Engine ${report.engine}; turn ${report.turn ?? 'unconfirmed'}. Input leases ${report.leases}.`;
  const recovery = ' Claude is stopped.' + (notice ? ` ${notice} Session approvals are retained.`
    : report.engine === 'unconfirmed' ? ' Reconnect sleight for a fresh engine.'
    : ' After the next user message, the next call starts a fresh engine; acquire the app again. Session approvals are retained.');
  if (report.resources !== 'clear' || report.leases !== 'released and checked' || report.engine === 'unconfirmed')
    return `sleight stop: Input cleanup unconfirmed.${recovery} In flight: ${toolCounts(inFlight) || 'none'}. ${engine} ` +
      `Detail: ${quoted(report.error ?? report.observed?.error ?? 'resource inspection unavailable', 100)}.`;
  const clean = calls => { return `sleight stop: in flight: ${calls || 'none'}. ${engine} ${inputText(report)}${recovery}`; };
  const titled = clean(inFlight.join(', '));
  // Only the closing words about approvals may fall outside. One call keeps its title, cut to what fits.
  const over = titled.length - ' Session approvals are retained.'.length - SHOWN;
  if (over <= 0) return titled;
  return clean(inFlight.length === 1 ? inFlight[0].slice(0, -over - 1) + '…' : toolCounts(inFlight));
}
