// A plugin install puts sleight-mcp on nobody's PATH, so a message that asks a person to run it names it in full.
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export function launcherCommand(bin = fileURLToPath(new URL(process.platform === 'win32' ? '../bin/sleight-mcp.cmd' : '../bin/sleight-mcp', import.meta.url)),
  { home = homedir(), platform = process.platform } = {}) {
  if (platform === 'win32') return `"${bin}"`;
  const plain = path => /^[\w@%+=:,./-]+$/.test(path);
  // ~ stays outside quotes, where the shell expands it.
  if (bin.startsWith(home + '/') && plain(bin.slice(home.length))) return '~' + bin.slice(home.length);
  return plain(bin) ? bin : `'${bin.replaceAll("'", "'\\''")}'`;
}
const LAUNCHER = launcherCommand();
// Give this one of sleight's own lines only, never app or page text.
export const withLauncher = line => line.replace('sleight-mcp', () => LAUNCHER);
