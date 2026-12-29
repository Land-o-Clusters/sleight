import { compactJsDescription, engineJsVariant, GLIDE_FIRST_ACTION_CUE } from './tool-description.mjs';
import { flatTool } from './tool-schema.mjs';
import { DOCUMENT_TOOL, FLOW_TOOL, engineBrowserOpen as engineBrowserOpenSetting, engineOpenTool, widenTurboOpen, withBrowserOpenFirst } from './catalog-tools.mjs';
import { NATIVE_HANDOFF_TOOL } from './native-handoff.mjs';
import { hostWording, isGrokClient } from './host-label.mjs';
import { TURN_START, TURN_START_TOOL, codexTurnClient } from './codex-turn.mjs';

export const HIDDEN_TOOLS = new Set(['js_add_node_module_dir']);
export const TURN_END_TOOL = 'turn_ended';

// SLEIGHT_PROMPT=lean descriptions of the tools sleight adds. Each tool keeps its default text.
const LEAN_TOOL_DESCRIPTIONS = {
  app_handoff: "Non-browser: wait Continue, reread app. Away: end turn, ask user to sign in and reply. Never request passwords/codes. Cancel keeps app open.",
  document_scope: 'Ask the user to approve the last observed document or window for this session, after a js call with only let app = await cua.getApp("App") (or { windowId: 123 }). Actions need an approved matching Window and URL; window changes stop them. A mistake guard, not isolation from arbitrary JavaScript.',
  review_changes: 'Shows this session\'s saved-file changes. Before editing, read the window with a standalone cua.getApp call. op "list": each touched document\'s diff or size/date summary; op "review": the user picks Keep, Undo or Later per document. Only the user can decide. Undo restores the session backup, refusing if the file changed after the last agent action; unsaved buffers aren\'t restored. Backups end with the session.',
  flow_exception: 'Ask the user to allow, once, the exact call a flow rule last stopped. No decision arguments. Retry the identical call after approval; never work around a refusal.',
  turn_ended: 'Internal: sleight hooks call this. Never call it yourself.',
};
export const promptTool = (tool, prompt) => prompt === 'lean' && LEAN_TOOL_DESCRIPTIONS[tool?.name] ? { ...tool, description: LEAN_TOOL_DESCRIPTIONS[tool.name] } : tool;
const TURN_END_DESCRIPTION = 'Internal to sleight: its hooks call this when a Claude turn ends. Never call it yourself.';

// The server marks turn_ended with `_meta.ui.visibility: []`, which Claude Code
// reads as "callable by no one", the mod included. Drop that, and describe it
// as internal; the mod refuses model calls to it. Other hosts keep the mark:
// Codex hides the tool from the model and its plugin hooks still call it.
function internalTurnEnd(tool, keepHidden = false) {
  const { _meta, ...rest } = tool;
  const { ui, ...otherMeta } = _meta ?? {};
  const meta = keepHidden && ui !== undefined ? { ...otherMeta, ui } : otherMeta;
  return {
    ...rest,
    description: TURN_END_DESCRIPTION,
    ...(Object.keys(meta).length ? { _meta: meta } : {}),
  };
}

export function toolAudience(info) {
  const modHost = hostWording(info).claudeCode && !isGrokClient(info);
  return { modHost, codexTurbo: !modHost && codexTurnClient(info) };
}

export function presentTools(list, { nativeMac, nativeWindows, inputLease, documentMode, modHost, codexTurbo, directBrowser,
  localTools, flowRules, review, firstCallBatch, batchingDescription, prompt = process.env.SLEIGHT_PROMPT,
  engineBrowserOpen = engineBrowserOpenSetting(), flatSchemas, unflatLog, surface }) {
  const { tools, ...result } = list;
  if ((modHost || codexTurbo) && directBrowser?.unavailable?.()) directBrowser = undefined;
  return { ...result, tools: tools
    .filter(t => !HIDDEN_TOOLS.has(t.name))
    .map(t => { const flat = flatTool(t, unflatLog); if (flat !== t) flatSchemas?.set(t.name, t.inputSchema); return flat; })
    .filter(t => !documentMode || t.name === 'js' || t.name === TURN_END_TOOL)
    .map(t => (t.name === TURN_END_TOOL ? internalTurnEnd(t, !modHost) : t))
    .map(t => {
      if (t.name !== 'js') return t;
      if (nativeMac && documentMode && typeof t.description === 'string') t = { ...t, description: t.description.replace(GLIDE_FIRST_ACTION_CUE, '') };
      // The engine's computer-only description says its browser APIs are disabled (cua-repl's browser-disabled part).
      surface?.(typeof t.description === 'string' &&
        (engineJsVariant(t.description)?.variant === 'computer' || /(?:^|\n)Browser APIs are disabled\.(?:\n|$)/.test(t.description)));
      const compact = compactJsDescription(t.description, firstCallBatch);
      if (compact !== undefined) return { ...t, description: engineBrowserOpen && !documentMode ? withBrowserOpenFirst(compact) : compact };
      const description = firstCallBatch ? batchingDescription(t.description, firstCallBatch, prompt) : t.description;
      return { ...t, description: engineBrowserOpen && !documentMode ? withBrowserOpenFirst(description) : description };
    })
    .concat(documentMode ? [DOCUMENT_TOOL, ...(localTools?.tools ?? []).filter(t => t.name === 'select_window')] : (localTools?.tools ?? []), review ? [review] : [], flowRules ? [FLOW_TOOL] : [],
      (modHost || codexTurbo) && directBrowser ? directBrowser.tools().map(t => engineBrowserOpen ? widenTurboOpen(t, directBrowser.browser) : t)
        : engineBrowserOpen && !documentMode ? [engineOpenTool(prompt)] : [],
      codexTurbo ? [structuredClone(TURN_START)] : [],
      // app_handoff refuses document-scoped surfaces, so document mode doesn't advertise it.
      documentMode || nativeWindows || nativeMac && !inputLease ? [] : [structuredClone(NATIVE_HANDOFF_TOOL)])
    // Claude Code can search for the rest. Other hosts still receive the whole catalog.
    .map(t => promptTool(t, prompt))
    .map(t => t.name === TURN_END_TOOL || t.name === TURN_START_TOOL ? t : {
      ...t, _meta: { ...t._meta, 'anthropic/alwaysLoad': ['js', 'open_file', 'browser_open'].includes(t.name) },
    }) };
}
