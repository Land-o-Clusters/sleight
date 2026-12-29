// Closed vocabulary shared by numbered reads and surface admission.
export const MAC_DRIVER_ROLES = ['standard window', 'floating window', 'button', 'text', 'text field', 'secure text field', 'text entry area', 'combo box', 'checkbox', 'radio button', 'container', 'scroll area', 'menu', 'menu bar', 'menu bar item', 'menu item', 'sheet', 'dialog', 'popover', 'alert', 'split group', 'toolbar', 'tab group', 'table', 'row', 'column', 'cell', 'outline', 'image', 'link', 'web area', 'slider', 'list', 'layout area', 'layout item', 'heading', 'pop up button', 'disclosure triangle', 'value indicator', 'menu button', 'tab', 'progress indicator', 'switch', 'stepper', 'search field', 'splitter', 'scroll bar', 'HTML content', 'toggle button', 'browser', 'ruler', 'ruler marker', 'color well', 'handle', 'grid', 'separator', 'increment arrow button', 'decrement arrow button', 'increment page button', 'decrement page button', 'close button', 'zoom button', 'minimize button', 'full screen button',
].sort((a, b) => b.length - a.length);

const rolePattern = new RegExp('^(?:' + MAC_DRIVER_ROLES.join('|') + ')(?=[ ,(]|$)');
export const macDriverRole = body => rolePattern.exec(body)?.[0] ?? '';
