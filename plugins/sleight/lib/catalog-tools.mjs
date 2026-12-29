export const DOCUMENT_TOOL = {
  name: 'document_scope',
  description: 'Ask the user to approve the last observed document or window for this session. ' +
    'First use js with only let app = await cua.getApp("App") or let app = await cua.getApp({ windowId: 123 }). ' +
    'Actions require an approved matching Window and URL. Window changes stop further actions. ' +
    'This is a mistake guard, not isolation from arbitrary JavaScript.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

export const FLOW_TOOL = {
  name: 'flow_exception',
  description: 'Ask the user to allow the exact call most recently stopped by a flow rule, once. No decision arguments are accepted. Retry the identical call after approval; never work around a refusal.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

export const REPLAY_TOOL = {
  name: 'replay',
  _meta: { 'anthropic/alwaysLoad': false },
  description: 'Run a recorded sleight script in this session. Pass the JSON script made by sleight-mcp record. ' +
    'On a stop, returns the 1-based step, error, remaining steps (including the stopped step), each step\'s wait and a fresh full window read when available. ' +
    'Finish from that window using js and the existing app handles; a stopped batch may have sent some input, so inspect it before continuing. ' +
    'The user approves apps as for js. Positions require allowPositions. Missing first elements wait up to waitMs (default 5000, 0 disables); ' +
    'calls that may have sent input stop without retrying.',
  inputSchema: {
    type: 'object',
    properties: {
      script: { type: 'object', properties: { sleightReplay: { const: 1 }, steps: { type: 'array', items: { type: 'object' } } }, required: ['sleightReplay', 'steps'] },
      waitMs: { type: 'integer', minimum: 0, maximum: 60000 },
      allowPositions: { type: 'boolean' },
    },
    required: ['script'], additionalProperties: false,
  },
};

export const engineBrowserOpen = (env = process.env) => env.SLEIGHT_BROWSER_CORE === '1';

const schema = { type: 'object', properties: { url: { type: 'string', maxLength: 2048 }, browser: { type: 'string', maxLength: 128 } },
  required: ['url', 'browser'], additionalProperties: false };
export const ENGINE_OPEN_TOOL = Object.freeze({ name: 'browser_open',
  description: 'First call for a web page in a named browser: opens the URL in a new tab in one call and returns the window (title, tabs, page tree) plus the js handle for the next actions. Use it instead of getApp when the task gives a URL.',
  inputSchema: schema });
export const LEAN_ENGINE_OPEN_DESCRIPTION = 'Open a URL in a new tab of a named browser in one call; returns the window\'s title, tabs, tree and js handle.';
export const BROWSER_OPEN_FIRST = 'For a web page in a named browser, call browser_open first; it returns the window.';
export function withBrowserOpenFirst(text) {
  if (typeof text !== 'string' || text.includes(BROWSER_OPEN_FIRST)) return text;
  const after = "Use cua.getState() only to find an app or browser you can't name.";
  if (text.includes(after)) return text.replace(after, after + ' ' + BROWSER_OPEN_FIRST);
  return text + ' ' + BROWSER_OPEN_FIRST;
}
export const engineOpenTool = prompt => prompt === 'lean' ? { ...ENGINE_OPEN_TOOL, description: LEAN_ENGINE_OPEN_DESCRIPTION } : { ...ENGINE_OPEN_TOOL };

// Turbo's own tool with one more sentence, and a browser field that takes any name: the relay routes by that name.
export function widenTurboOpen(tool, browser) {
  if (tool?.name !== 'browser_open') return tool;
  const { enum: _, ...field } = tool.inputSchema?.properties?.browser ?? { type: 'string' };
  return { ...tool, description: `${tool.description} Another browser app, by name, opens on the engine path in one call; act on it in js with the handle the result names. ${browser} is turbo's.`,
    inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, browser: field } } };
}
