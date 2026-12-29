// The host a session runs in, as the menu bar names it ("Codex 0.160.0", "Claude Code 2.1.289"), taken only from the
// MCP client's own `initialize` clientInfo. A missing or odd field is left out, never guessed. No host has been seen to
// report its model through MCP (Claude Code 2.1.289 and Codex 0.160.0 send name, title and version), so there is no model.

const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,39}$/;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,31}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,71}$/;
// Clients that send a fixed name and version, read from their own code: Cursor 3.25.6's editor sends
// {name: "cursor-vscode", version: "1.0.0"} and cursor-agent 2026.09.10 sends {name: "Cursor", version: "1.0.0"}.
// That version names no Cursor release, so it is left out.
const FIXED = new Map([['cursor-vscode', { name: 'Cursor', version: '1.0.0' }], ['Cursor', { name: 'Cursor', version: '1.0.0' }],
  ['Grok Bot', { name: 'Grok Bot', version: '1' }]]); // shell protocol version, not the Grok Bot release

const clean = (value, pattern) => typeof value === 'string' && pattern.test(value.trim()) ? value.trim() : undefined;

// GL1 on Grok CLI 1.0.13 recorded grok-shell-computer and grok-shell-sleight: the suffix is the server key.
export const isGrokClient = info => typeof info?.name === 'string' && info.name.startsWith('grok-shell-');

// Whether the client can answer a form with no person seeing it, so only session access to an app may go out as one.
// Codex's full-access mode and auto-review can, T3 Code does it for its Codex threads, Grok has its own auto-review, and a
// program on the Agent SDK answers forms in code. A client or an entrypoint sleight doesn't know counts too. Known to ask the
// person: Claude Code's own apps (a hook the user wrote can still answer there) and sleight's replay command.
// Read in Claude Code 2.1.357, 2026-12-23: a terminal, `claude -p`, and the names its remote sessions carry.
const CLAUDE_SESSIONS = new Set(['cli', 'sdk-cli', 'remote', 'remote_mobile', 'ssh-remote']);
export function answersForms(info, env = process.env) {
  const name = typeof info?.name === 'string' ? info.name.trim() : '', entry = env.CLAUDE_CODE_ENTRYPOINT;
  if (name === 'sleight-replay') return false;
  if (name ? name !== 'claude-code' : !entry) return true;
  if (entry === 'claude-desktop') return false; // it declines every form, and the launcher gives it the panel
  // The Agent SDK keeps an entrypoint it inherits, such as `cli` from the terminal that started the program, but always adds
  // its version (SDK 0.3.248). The VS Code extension runs on the SDK, so it counts too.
  return !!env.CLAUDE_AGENT_SDK_VERSION || !!entry && !CLAUDE_SESSIONS.has(entry);
}

// The client's display name without a version: its title ("Codex", "Claude Code"), a fixed client's own name, or the
// name in title case ("codex-mcp-client" is "Codex Mcp Client").
export function hostName(info) {
  if (!info || typeof info !== 'object') return undefined;
  const title = clean(info.title, NAME);
  if (title) return title;
  if (isGrokClient(info)) return 'Grok';
  const raw = clean(info.name, NAME);
  if (!raw) return undefined;
  if (FIXED.has(raw)) return FIXED.get(raw).name;
  return /[A-Z\s]/.test(raw) ? raw : raw.split(/[-_]+/).filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join(' ');
}

export function hostLabel(info) {
  const name = hostName(info);
  if (!name) return undefined;
  const version = clean(info.version, VERSION);
  const fixed = !clean(info.title, NAME) && FIXED.get(clean(info.name, NAME));
  return version && version !== fixed?.version ? `${name} ${version}` : name;
}

export const validHostLabel = value => typeof value === 'string' && LABEL.test(value);

// Claude Code keeps "Claude" in the panel. Other hosts use clientInfo.title, or a titled
// form of clientInfo.name ("cursor" becomes "Cursor"). Missing identity stays "this agent".
// Claude Code is a positive signal only: the client name "claude-code", which both the CLI (2.1.289) and the desktop
// app's Code tab (its bundled 2.1.299) send, or, with no client name at all, Claude Code's own CLAUDE_CODE_ENTRYPOINT.
// Any other name, a lookalike such as "claude-desktop" included, is a host without the mod (see relay modHost).
export function hostWording(info, env = process.env) {
  const name = typeof info?.name === 'string' && info.name.trim() ? info.name.trim() : undefined;
  const claudeCode = name ? name === 'claude-code' : !!env.CLAUDE_CODE_ENTRYPOINT;
  if (claudeCode) return { claudeCode: true, host: 'Claude', panel: 'claude-code' };
  // The same name the menu bar shows ("Cursor" for Cursor's cursor-vscode). An odd name gets the generic wording.
  const host = hostName(info);
  if (!host) return { claudeCode: false, host: undefined, panel: 'generic' };
  return { claudeCode: false, host, panel: host };
}
