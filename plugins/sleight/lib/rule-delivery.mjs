// Only relay-created items can establish delivery. A matching page string or an internal
// preparation must never spend the first delivery of safety rules. Symbols survive the
// relay's content clones but do not cross the JSON boundary.
const TRUSTED = Symbol('sleight rules');

// Keep the shared skill pinned. Only the injected copy names the host's tool surface.
export function guidanceForHost(text, grok = false) {
  return grok ? text.replaceAll('`mcp__plugin_sleight_computer__js`',
    '`computer__js` (`sleight__js` for a direct MCP entry) through Grok\'s `use_tool`') : text;
}

export function ruleDelivery() {
  return {
    item: text => ({ type: 'text', text, [TRUSTED]: text }),
    trusted: item => item?.type === 'text' && !!item[TRUSTED] && item.text === item[TRUSTED],
  };
}
