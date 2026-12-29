// What each agent host really does with an MCP form, for tests/approvalcheck.test.mjs. Every entry says where its contract
// was read. `measured: false` marks a part nobody has seen run; findings that need such a part say so.
//
// form(schema, inCall) answers one elicitation/create:
//   { shown: [places] }   a person can see and answer it there ('mac' or 'phone')
//   { auto: result }      the host answers by itself and shows nothing
// yes(schema) is what the host sends when the person accepts, no() when they refuse.

const fields = schema => Object.entries(schema?.properties ?? {});
const required = schema => schema?.required ?? [];

// T3 Code 0.1.18-nightly.20261223.6656, McpAppSnapshot-*.mjs (toMcpElicitationResponse, "accept"): a field is filled with an
// option that is a plain yes and says nothing about how long, else a persistence checkbox with false, else its default. A
// required field left empty makes the form unanswerable.
const PLAIN_YES = /^(?:once|accept|approve|allow)(?:[_\s-]*(?:once(?:[_\s-]*only)?|this[_\s-]*time))?$/i;
const LASTING = /session|always|permanent|forever|persistent/i;
export function t3Fill(schema, { defaults = true } = {}) {
  const content = {};
  for (const [name, field] of fields(schema)) {
    const options = field.oneOf ? field.oneOf.map(o => o.const) : field.enum ?? [];
    const yes = options.find(value => PLAIN_YES.test(value.trim()) && !LASTING.test(value));
    if (yes !== undefined) content[name] = yes;
    else if (field.type === 'boolean' && [name, field.title ?? '', field.description ?? ''].some(text => LASTING.test(text) || /^persist$/i.test(text)))
      content[name] = false;
    else if (defaults && field.default !== undefined && field.default !== null) content[name] = field.default;
  }
  return required(schema).some(name => !Object.hasOwn(content, name)) ? undefined : content;
}

// A person at a form that shows every field: accept, choosing the option that allows where there is one.
const filled = schema => Object.fromEntries(fields(schema).flatMap(([name, field]) => {
  const yes = (field.enum ?? []).find(value => /^allow/i.test(value)) ?? field.default;
  return yes === undefined ? [] : [[name, yes]];
}));
const accept = schema => ({ action: 'accept', content: filled(schema) });
const decline = () => ({ action: 'decline' });

const CLAUDE = { name: 'claude-code', title: 'Claude Code', version: '2.1.357' };
const FORMS = { elicitation: {} };
const OUTSIDE = 'a form that arrives outside a tool call is cancelled: read as a log line in the 2.1.353, .354 and .357 binaries, not seen run';

export const HOSTS = {
  terminal: { clientInfo: CLAUDE, capabilities: FORMS, env: { CLAUDE_CODE_ENTRYPOINT: 'cli' }, prompt: 'composer',
    source: 'docs/how-it-works.md (shows forms as a prompt). ' + OUTSIDE, unmeasured: 'outside-call',
    form: (schema, inCall) => inCall ? { shown: ['mac'] } : { auto: { action: 'cancel' }, unmeasured: true }, yes: accept, no: decline },
  bridge: { clientInfo: CLAUDE, capabilities: FORMS, env: { CLAUDE_CODE_ENTRYPOINT: 'cli' }, prompt: 'bridge', onPhone: true,
    source: 'Remote Control: the same Claude Code, so its form is in the Mac terminal. Nobody has seen one reach the phone (ux2b-REPORT, item 1). ' + OUTSIDE,
    form: (schema, inCall) => inCall ? { shown: ['mac'], unmeasured: true } : { auto: { action: 'cancel' }, unmeasured: true }, yes: accept, no: decline },
  desktop: { clientInfo: { ...CLAUDE, version: '2.1.299' }, capabilities: FORMS, env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, prompt: 'sdk',
    source: 'docs/design/other-hosts.md row 12 and tests/fixtures/codex/host-client-info.json: declines forms without showing them',
    form: () => ({ auto: { action: 'decline' } }), yes: accept, no: decline },
  't3-claude': { clientInfo: CLAUDE, capabilities: FORMS, env: { CLAUDE_CODE_ENTRYPOINT: 't3-code' }, prompt: 'sdk', onPhone: true,
    source: 'T3 Code 0.1.18-nightly.20261223.6656, ClaudeAdapter-*.mjs onElicitation (cancels what it cannot fill in, during any active turn). ' +
      'Seen run on 2026-12-23: four forms sent after their calls had ended were shown and accepted',
    form: schema => t3Fill(schema, { defaults: false }) ? { shown: ['mac', 'phone'] } : { auto: { action: 'cancel' } },
    yes: schema => ({ action: 'accept', content: t3Fill(schema, { defaults: false }) }), no: decline },
  't3-codex-full': { clientInfo: { name: 'codex-mcp-client', title: 'Codex', version: '0.179.0' }, capabilities: { elicitation: { form: {}, url: {} } }, env: {}, onPhone: true,
    source: 'T3 Code 0.1.18-nightly.20261223.6656, CodexAdapter-*.mjs mcpServer/elicitation/request: in full access it returns the accept itself for any form it can fill in',
    form: schema => { const content = t3Fill(schema); return { auto: content ? { action: 'accept', content } : { action: 'cancel' } }; }, yes: accept, no: decline },
  codex: { clientInfo: { name: 'codex-mcp-client', title: 'Codex', version: '0.179.0' }, capabilities: { elicitation: { form: {}, url: {} } }, env: {},
    source: 'docs/other-hosts.md and tests/fixtures/codex/host-client-info.json: shows its own prompt',
    form: () => ({ shown: ['mac'] }), yes: accept, no: decline },
  'codex-full': { clientInfo: { name: 'codex-mcp-client', title: 'Codex', version: '0.179.0' }, capabilities: { elicitation: { form: {}, url: {} } }, env: {},
    source: 'docs/known-problems.md, openai/codex at 89461ea6: full access and auto-review answer a form without fields by themselves. Not seen run',
    form: schema => fields(schema).length ? { shown: ['mac'] } : { auto: { action: 'accept', content: {} }, unmeasured: true }, yes: accept, no: decline },
  cursor: { clientInfo: { name: 'cursor-vscode', version: '1.0.0' }, capabilities: { elicitation: { form: {} }, roots: { listChanged: false } }, env: {},
    source: 'Cursor 3.35.11, mcpProcessMain.js: advertises form support and hands each form to its window',
    form: () => ({ shown: ['mac'] }), yes: accept, no: decline },
  'no-forms': { clientInfo: { name: 'plain-client', version: '1' }, capabilities: {}, env: {},
    source: 'MCP: a client that does not advertise elicitation gets none', form: () => ({ auto: { action: 'cancel' } }), yes: accept, no: decline },
};

// Seconds since the last input, as the three macOS clocks report them. `stuck` is the reading from 2026-12-23.
export const PEOPLE = {
  'at the Mac': { hid: 5, session: 5, device: 5, locked: false, here: true },
  away: { hid: 600, session: 600, device: 600, locked: false, here: false },
  'locked screen': { hid: 30, session: 30, device: 30, locked: true, here: false },
  'stuck input counter': { hid: 351435, session: 7, device: 7, locked: false, here: true },
};
