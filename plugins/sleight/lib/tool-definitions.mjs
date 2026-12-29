import { readPluginVersion } from './version.mjs';
import { SELECT_WINDOW_TOOL } from './select-window.mjs';
import { glideJsDescription } from './tool-description.mjs';

// sleight's own tools for what the engine can't reach: apps' status items in
// the menu bar and notification banners (lib/menubar.js, System Events UI
// scripting). Each app's status item, and notifications as a whole, need the
// user's approval once per session.
const MENU_BAR_TOOLS = [
  {
    name: 'menu_bar',
    description: "macOS menu bar status icons. " +
      "Use js for app menus. " +
      'apps lists owners. open returns a menu (then closes it) ' +
      'or a window with numbered elements. choose takes path (titles top down). ' +
      'press clicks element in the window. close dismisses the menu. item selects among ' +
      'items of one app (default 0). The user approves each app once per session.',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['apps', 'open', 'choose', 'press', 'close'] },
        app: { type: 'string', description: 'The app, as "apps" names it' },
        path: { type: 'array', items: { type: 'string' } },
        element: { type: 'integer' },
        item: { type: 'integer' },
      },
      required: ['op'],
      additionalProperties: false,
    },
  },
  {
    name: 'notifications',
    description: 'list returns visible notification banners with text and button names. ' +
      'press clicks `button` on `banner`. ' +
      'The user can allow one session or always.',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['list', 'press'] },
        banner: { type: 'integer' },
        button: { type: 'string' },
      },
      required: ['op'],
      additionalProperties: false,
    },
  },
];

const DRAG_TOOL = {
  name: 'drag',
  // app.drag moved no priority row in Safari form-settings r1 or r3 (race-1017); this tool moved 6 of 6.
  description: 'A drag that holds the mouse down and moves in steps, for what app.drag in the js tool can\'t do, such as ' +
    'reordering list rows or moving selected text (select it with js first). `from` accepts an element number from the last window read or "the current text selection"; ' +
    '`to` accepts an element number or "end of line N" (one-based AX visual line in the focused text area). Numbers must identify a unique named AX element. ' +
    'Both accept [x,y] in engine ' +
    'screenshot coordinates from window top-left. Omit `windowId` for one window; an ambiguous target refuses. ' +
    'Both points must be in window content. A text drag requires a non-blank selection and both points in the same text area or field. ' +
    'Between windows of one app, only `from: "the current text selection"`, `to: "end of line N"`, `windowId` and a different `toWindowId` work. ' +
    'N is the destination visual line. Acquire A and B with cua.getApp({windowId}). ' +
    'Then select text in A, then call drag. Do not select B afterward. Glide moves plain text only. ' +
    'A lost-text error tells you to press Cmd+Z in the target app and named window. ' +
    'Selected text moves through Accessibility first, with no pointer or focus change. If unchanged, ' +
    'it tries uncovered background PID posting (500 ms hold). ' +
    'Only if those paths fail without changing text does it fall back to foreground, after the user has paused typing and using the mouse; ' +
    'an unavailable private window-local API also selects foreground before posting. ' +
    'Foreground fallback moves the pointer and restores it and the front app. Non-text drags require readback to verify the move. ' +
    'For a line-end text drop, use the final glyph bounds, never a zero-length end-of-line range. The user approves each app once per session.',
  inputSchema: {
    type: 'object',
    properties: {
      app: { type: 'string', description: 'App name, bundle ID or path' },
      windowId: { type: 'integer', minimum: 1, description: 'Window ID from the engine inventory, not an index or handle' },
      toWindowId: { type: 'integer', minimum: 1, description: 'Different destination window of the same app; requires windowId' },
      from: { description: 'Element number, [x, y], or "the current text selection"' },
      to: { description: 'Element number, [x, y], or "end of line N"' },
      holdMs: { type: 'integer', description: 'How long to hold before moving (default 500)' },
      steps: { type: 'integer', description: 'Moves between start and end (default 25)' },
    },
    required: ['app', 'from', 'to'],
    additionalProperties: false,
  },
};

export function localToolDefinitions(env = process.env) {
  const tools = [
    ...(env.SLEIGHT_SELECT_WINDOW === '0' ? [] : [SELECT_WINDOW_TOOL]),
    ...(env.SLEIGHT_MENU_BAR === '0' ? [] : MENU_BAR_TOOLS),
    ...(env.SLEIGHT_HOVER === '0' ? [] : [HOVER_TOOL]),
    ...(env.SLEIGHT_DRAG === '0' ? [] : [DRAG_TOOL]),
    ...(env.SLEIGHT_OPEN_FILE === '0' ? [] : [OPEN_FILE_TOOL]),
  ];
  return env.SLEIGHT_PROMPT === 'lean' ? tools.map(leanToolDescription) : tools;
}

// Change only descriptions, including descriptions nested inside argument schemas.
// Safety sentences stay in the original constants, shared by both variants.
function leanToolDescription(tool) {
  const descriptions = {
    menu_bar: 'Status icons; menus use js. item=0. The user approves each app once per session.',
    notifications: 'Banners. The user can allow one session or always.',
  };
  const replacements = [
    ['No exact title: unique same-app suffix after whitespace or at title start. Suffix needs 12+ code points after trim(), excluding Cf/M. Match original request.', 'No exact title: unique same-app suffix after whitespace; 12+ code points after trim(), excluding Cf/M. Match original request.'],
    ['Use windowNumber to distinguish equal titles. ', ''],
    ['`at`: window top-left origin.', '`at`: window-relative.'],
    ['If unchanged, it tries uncovered background PID posting (500 ms hold).', 'Then uncovered PID posting (500 ms hold) if unchanged.'],
    ['A drag that holds the mouse down and moves in steps, for what app.drag in the js tool can\'t do, such as reordering list rows or moving selected text (select it with js first).', 'Stepped drag for list rows; select text with js first.'],
    ['`from` accepts an element number from the last window read or "the current text selection"; `to` accepts an element number or "end of line N" (one-based AX visual line in the focused text area). Numbers must identify a unique named AX element. Both accept [x,y] in engine screenshot coordinates from window top-left.',
      'from/to: unique named AX numbers or window screenshot [x,y] from top-left. Text: "the current text selection" to "end of line N" (1-based destination visual line).'],
    ['Between windows of one app, only `from: "the current text selection"`, `to: "end of line N"`, `windowId` and a different `toWindowId` work. N is the destination visual line. Acquire A and B with cua.getApp({windowId}).',
      'Same app: windowId=A, different toWindowId=B. Acquire A and B.'],
    ['Reports takeoverMs. ', ''],
    ['App name or bundle ID, such as TextEdit or com.apple.TextEdit', 'App name or bundle ID'],
    ['op "read" returns the window as numbered elements plus a screenshot file; "click" presses `element` (or a window-relative `point`, which brings the app to the front); "type" sends `text`; "key" presses `key` ("Return", "super+v"); "scroll" moves `amount` lines, positive up.',
      'read: tree/image; click: element or `point`, which brings the app to the front. Other ops use their named argument.'],
    ['Running app name, bundle ID or path', 'App name, bundle ID or path'],
    ['Window title, use when no file URL is known', 'Title if no URL'],
    ['Exact file URL from AXDocument, preferred over title', 'Exact AXDocument URL, preferred'],
    ['Native window number, to distinguish equal titles', 'Native window number for equal titles'],
    ['The app, as "apps" names it', 'Name from apps'],
    ['How long to hold before moving (default 500)', 'Hold ms (default 500)'],
    ['Moves between start and end (default 25)', 'Steps (default 25)'],
    ['Window ID from the engine inventory, not an index or handle', 'Engine window ID, not an index or handle'],
    ['Different destination window of the same app; requires windowId', 'Same-app destination window; requires windowId'],
    ['Hover dwell, default 1500 ms; increase only if needed', 'Dwell ms (default 1500); increase only if needed'],
    ['click: the element number from read', 'click: number from read'],
    ['click: window-relative [x, y]', 'click: window [x, y]'],
    ['type: the exact text to send', 'type: exact text'],
    ['key: Return, Tab, Escape, super+v, …', 'key: key or chord'],
    ['The file to open', 'File path'],
    ['App name, bundle ID or path', 'App'],
    ['Exact title if no URL', 'Exact title'],
    ['Exact AXDocument URL, preferred', 'Exact URL, preferred'],
    ['Native window number for equal titles', 'Native window number'],
    ['Name from apps', 'App'],
    ['click: number from read', 'Element from read'],
    ['click: window [x, y]', 'Window [x, y]'],
    ['type: exact text', 'Exact text'],
    ['key: key or chord', 'Key/chord'],
    ['scroll: lines, positive up', 'Lines, positive up'],
  ];
  const visit = value => {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'description' ?
      replacements.reduce((text, [from, to]) => text.replace(from, to), item) : visit(item)]));
  };
  return visit({ ...tool, description: descriptions[tool.name] ?? tool.description });
}

// Opening a document through an app's Open panel brought TextEdit to the front for about a second
// in 3 of about 21 textedit-edit runs (2026-10-10, WindowServer log), while the owner worked. `open -g`
// opens it with the app left in the background, in one call instead of about four actions.
export const OPEN_FILE_TOOL = {
  name: 'open_file',
  description: 'Open an existing file in an app without bringing the app forward, instead of its File > Open panel, ' +
    'which can take the user\'s focus. Absolute or ~/ path. The result includes the window ' +
    'and its app handle for the next action. The user approves each app once per session.',
  inputSchema: {
    type: 'object',
    properties: {
      app: { type: 'string', minLength: 1, description: 'App name or bundle ID, such as TextEdit or com.apple.TextEdit' },
      path: { type: 'string', minLength: 1, description: 'The file to open' },
    },
    required: ['app', 'path'], additionalProperties: false,
  },
};

export const HOVER_TOOL = {
  name: 'hover',
  description: 'Hover with the real pointer only after Help text, secondary actions, right-click and keys fail. ' +
    'Tell the user first that it will move their pointer and bring the app forward for about N seconds: ' +
    'the dwell plus capture and restoration (about two seconds with the default dwell). ' +
    '`at`: window top-left origin. Pass an exact `windowTitle` when several windows show. ' +
    'Requires Screen Recording permission. Refuses points covered by another app or a different window of the same app; do not retry unchanged. ' +
    'Brings the app forward, waits for hover UI, captures a screenshot while hovered, then ' +
    'restores the pointer and front app. Reports takeoverMs. The user approves each app once per session.',
  inputSchema: {
    type: 'object',
    properties: {
      app: { type: 'string', minLength: 1, description: 'App name, bundle ID or path' },
      windowTitle: { type: 'string', minLength: 1, description: 'Exact on-screen window title; required when the app has several windows. Missing or duplicate matches refuse.' },
      at: { type: 'array', items: { type: 'number', minimum: 0 }, minItems: 2, maxItems: 2 },
      waitMs: { type: 'integer', minimum: 100, maximum: 4000, description: 'Hover dwell, default 1500 ms; increase only if needed' },
    },
    required: ['app', 'at'], additionalProperties: false,
  },
};

function glideTool(tool) {
  if (tool.name === 'select_window') return { ...tool,
    description: 'Prefer js with cua.getApp(app,{window:title}) to select and read together. Supply app and either title or file URL. Add windowNumber for equal titles. A unique suffix after whitespace can match (12+ code points after trim, excluding Cf/M). Requires app approval. Check the window before acting.',
  };
  if (tool.name === 'menu_bar') return { ...tool,
    description: "apps lists macOS status icons. open reads a menu and dismisses it. choose takes a path of titles. " +
      "close dismisses a popover Glide opened. Numbered press is unavailable. item defaults to 0. Use js for app menus. App approval required.",
  };
  if (tool.name !== 'drag') return tool;
  const { windowId, toWindowId, from, to } = tool.inputSchema.properties;
  return { ...tool,
    description: 'Use the acquired app name or bundle ID. Omit timing options. Give windowId if several windows match. ' +
      'For app.drag, pass two element numbers from the latest read or two [x,y] screenshot points in the same window. ' +
      'To reorder a web list, set reorder:true (not yet in Chrome or other Chromium browsers). ' +
      'To move text through Accessibility, use "the current text selection" and "end of line N" (visual lines start at 1). Moved text arrives as plain text and loses formatting. ' +
      'Between windows of one app, acquire both by ID first, select in the source last, then supply windowId and toWindowId. Read again to verify.',
    inputSchema: { ...tool.inputSchema, properties: {
      app: { type: 'string', description: 'Acquired app name or bundle ID' },
      windowId: { ...windowId, description: 'Source window ID from the latest read' }, toWindowId, from, to,
      reorder: { type: 'boolean' },
    } },
  };
}

export const glideLocalTools = () => localToolDefinitions()
  .filter(tool => ['select_window', 'open_file', 'drag', 'menu_bar', 'notifications'].includes(tool.name)).map(glideTool);

export const OWN_RUNTIME_TOOLS = Object.freeze([
  { name: 'js', description: glideJsDescription(),
    inputSchema: { type: 'object', properties: { code: { type: 'string' }, title: { type: 'string' },
      timeout_ms: { type: 'integer', minimum: 1, maximum: 120000 } }, required: ['code'], additionalProperties: false } },
  { name: 'js_reset', description: 'Reset Mac JS and app handles. Acquire again.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'turn_ended', description: 'End the current computer-use turn.', inputSchema: { type: 'object', properties: {} } },
]);

export function glideHandshake(method, params, version) {
  if (method === 'ping') return {};
  if (method === 'initialize') return { protocolVersion: params?.protocolVersion ?? '2024-11-05',
    capabilities: { tools: {} }, serverInfo: { name: 'sleight', version: version ?? readPluginVersion() } };
}
