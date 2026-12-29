// GLS5 F5 key classes on an own-sheet grant, written out by hand. The parent
// (keys.mjs) and the helper (DriverKeyboard.ownSheetKeyClass) must both match.
// activate: Return and KP_Enter only, and only on the proven panel's own default.
export const keyClasses = {
  Return: 'activate', return: 'activate', enter: 'activate', KP_Enter: 'activate', kp_enter: 'activate',
  // Modified Return, Space and every other named key or chord refuse.
  'shift+Return': 'refuse', 'super+Return': 'refuse', 'control+enter': 'refuse', 'alt+KP_Enter': 'refuse',
  Space: 'refuse', space: 'refuse', 'shift+Space': 'refuse', 'super+space': 'refuse',
  'super+shift+g': 'refuse', 'shift+a': 'refuse', 'control+a': 'refuse', 'super+w': 'refuse', 'super+q': 'refuse',
  F5: 'refuse', F11: 'refuse', Home: 'refuse', PageDown: 'refuse', KP_5: 'refuse',
  Tab: 'navigation', 'shift+Tab': 'navigation', Escape: 'navigation', esc: 'navigation', Left: 'navigation', Down: 'navigation',
  'super+Tab': 'refuse', 'control+shift+Tab': 'refuse', 'shift+Left': 'refuse', 'super+Escape': 'refuse',
  n: 'text', N: 'text', '.': 'text', BackSpace: 'text', backspace: 'text', Delete: 'text', del: 'text',
  'super+Delete': 'refuse', 'super+BackSpace': 'refuse', 'shift+backspace': 'refuse', 'alt+del': 'refuse',
  numpadenter: 'refuse', super: 'refuse', 'shift+super': 'refuse', 'a+b': 'refuse', '': 'refuse',
};
export const textClasses = {
  'n.txt': 'text', 'Untitled 2.txt': 'text', 'a\nb': 'refuse', 'a\rb': 'refuse', 'a\tb': 'refuse', 'n.txt\r': 'refuse', 'a\u007fb': 'refuse',
  'a\u0085b': 'refuse', 'a b': 'refuse', 'a b': 'refuse', 'a​b': 'refuse', 'a‮b': 'refuse', 'café é.txt': 'text',
};
