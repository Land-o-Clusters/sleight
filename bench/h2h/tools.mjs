// All arms get the same untimed activation and fixture census.
export const needsForeground = name => Boolean(name) && name !== 'chrome-devtools';

// These are fixture UI operations. Never advertise host administration,
// arbitrary scripts, clipboard, global capture, filesystem or process tools.
export function toolsFor(name) {
  switch (name) {
    case 'sleight': return ['js', 'js_reset', 'drag', 'hover', 'select_window', 'open_file'];
    case 'axline': return ['observe', 'act', 'screenshot'];
    case 'peekaboo': return ['see', 'click', 'type', 'press', 'scroll', 'set_value', 'menu', 'hotkey',
      'select_text', 'action', 'verify_state', 'sleep', 'move', 'drag', 'swipe'];
    case 'agent-desktop': return ['snapshot', 'click', 'type', 'set_value', 'press', 'scroll', 'focus', 'select',
      'check', 'uncheck', 'skills_get', 'wait', 'find', 'get', 'list_surfaces', 'double_click', 'right_click',
      'mouse_click', 'screenshot', 'scroll_to', 'toggle', 'clear', 'triple_click', 'expand', 'collapse', 'is', 'hover', 'drag',
      'mouse_move', 'mouse_wheel', 'skills_list', 'version', 'list_displays'].map(t => 'desktop_' + t);
    case 'cua': return ['get_window_state', 'run_steps', 'click', 'double_click', 'right_click', 'type_text',
      'press_key', 'hotkey', 'set_value', 'scroll', 'move_cursor', 'invoke_menu', 'screenshot', 'zoom',
      'list_windows', 'get_guide', 'verify_state', 'wait_for', 'drag', 'get_screen_size',
      'get_cursor_position', 'parse_visual_regions'];
    case 'fmu': return ['cua'];
    default: throw Error('unsupported MCP arm');
  }
}
export const serverName = name => name === 'sleight' ? 'plugin:sleight:computer' : name;
export const allowedTools = name => toolsFor(name).map(tool => 'mcp__' + serverName(name).replaceAll(':', '_') + '__' + tool);
