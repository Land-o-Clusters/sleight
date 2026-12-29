import { execFileSync } from 'node:child_process';
import { homedir, userInfo } from 'node:os';

const CI_USERS = new Set(['runner', 'root', 'gitlab-runner', 'buildkite-agent', 'circleci', 'travis',
  'jenkins', 'codespace', 'gitpod', 'vsts', 'github-actions', 'builduser', 'node']);

// The person's name comes from the account, never from this file. Menus such as Log Out print it into recordings.
export function privateIdentity(platform = process.platform, read = execFileSync) {
  let name;
  if (platform === 'darwin') {
    try { name = read('/usr/bin/id', ['-F'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' }).trim(); }
    catch { throw Error('Could not read the macOS account name for the privacy check'); }
    if (!name) throw Error('Missing macOS account name for the privacy check');
  }
  return { home: homedir(), username: userInfo().username, name };
}

const word = text => new RegExp('(?<![\\p{L}\\p{N}])' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}])', 'iu');

export function privateMatches(text, { home, username, name } = privateIdentity()) {
  const matches = [];
  if (home && text.includes(home)) matches.push('home path');
  if (username?.length >= 4 && !CI_USERS.has(username.toLowerCase()) && text.includes(username)) {
    // Four-letter logins also occur inside words and hyphenated package tags.
    // Keep literal substring matching for longer names and for every home path.
    if (!/^[a-z]{4}$/i.test(username) || new RegExp(`(?<![a-zA-Z0-9_-])${username}(?![a-zA-Z0-9_-])`).test(text)) matches.push('username');
  }
  // A single word such as "runner" is an account's label, not a person's name.
  const parts = name?.split(/\s+/).filter(Boolean) ?? [];
  if (parts.length > 1) {
    // Consume slash pairs first. Only an unpaired slash starts a case-sensitive escape.
    const names = [word(name)];
    if (parts.at(-1).length >= 4) names.push(word(parts.at(-1)));
    if (names.some(pattern => pattern.test(text))) matches.push('full name');
    else if (text.includes('\\')) {
      const separated = text.replace(/\\\\|\\(?:[tnr]|u[\da-fA-F]{4})/g, ' ');
      if (names.some(pattern => pattern.test(separated))) matches.push('full name');
    }
  }
  return matches;
}

export function privateTrackedPath(path) {
  if (path.startsWith('race-1017/')) return 'private evidence directory';
  if (!path.includes('/') && path.endsWith('-REPORT.md')) return 'root lane report';
  return null;
}
