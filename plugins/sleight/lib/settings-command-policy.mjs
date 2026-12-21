// Each command family the launcher gates, with the forms that only read. Every other form in a family is refused
// unless a person started it, so a new writer is covered before anyone lists it here.
const READS = {
  hand: a => a.length === 1 && a[0] === 'status',
  turbo: a => a.length === 1 && a[0] === 'status',
  cursor: a => a.length === 1 && ['list', 'status'].includes(a[0]) || a.length === 2 && a[0] === 'check',
  permissions: a => !a.length || a.length === 1 && ['list', 'memory'].includes(a[0]) || a.length === 2 && a[0] === 'memory' && a[1] === 'list',
  allow: a => a.length === 1 && a[0] === 'list',
  // run-now runs a saved routine or watch the person installed; it changes no setting.
  routine: a => a.length === 1 && a[0] === 'list' || a[0] === 'run-now',
  watch: a => a.length === 1 && ['list', 'notes'].includes(a[0]) || a[0] === 'run-now',
  runs: a => a.length === 1 && a[0] === 'list' || a.length === 2 && a[0] === 'open' && /^\d{4}-\d{2}-\d{2}-[a-f0-9]{32}$/.test(a[1]),
  replay: () => false, record: () => false,
  menu: () => false, link: () => false, unlink: () => false,
};
export const GATED_COMMANDS = Object.keys(READS);

export function isPersonSettingsCommand(family, args) {
  return Object.hasOwn(READS, family) && !READS[family](args);
}
