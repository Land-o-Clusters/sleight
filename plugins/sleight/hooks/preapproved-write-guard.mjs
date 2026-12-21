import { GATED_COMMANDS, isPersonSettingsCommand } from '../lib/settings-command-policy.mjs';
import { writerOutputs } from './writer-outputs.mjs';
import { lexShell, shellSegments } from './shell-words.mjs';
import { inertPythonSegments } from './inert-python.mjs';
import { preapprovedWriteTarget as baseWriteTarget, resolvedMutationPath, foldName, PROTECTED, sourceData, inspectionSource, settingsText } from './preapproved-write-guard-base.mjs';

export { guardUnavailableReason, preapprovedWriteReason, PROTECTED } from './preapproved-write-guard-base.mjs';

const sealedNames = new Set(['preapproved.json', 'turbo.json', 'turbo-apps.json', 'turbo-owner.json',
  'electron-grants.json', 'hand.json', 'permissions.json', 'settings-link.json', 'routine-launcher.mjs']);
const settingsNames = new Set(['preapproved.json.lock', 'preapproved.json.lock.reclaim',
  'grant-seal.key', 'menu-presence.lock', 'menu-session.lock']);
const isSettingsFile = name => settingsNames.has(name) || sealedNames.has(name.replace(/\.seal$/, ''))
  || /^(?:routines|watches)\/[^/]+\/[^/]+\.json(?:\.seal)?$/.test(name);

// A SLEIGHT_ variable written into a shell startup file or Claude Code settings changes sleight for every later
// session. Literal file names and literal assignment text only, like the rest of this guard. One shell command counts as
// a whole, so text staged in a temporary file and then moved or appended there still counts. It catches mistakes and the
// plain spellings: escaped or computed names, and interpreter source files (a script that names both is not a write), get past it.
const startupFile = /\/(?:\.(?:zshrc|zshenv|zprofile|zlogin|bashrc|bash_profile|bash_login|profile|kshrc|cshrc|tcshrc|envrc)|etc\/(?:zshrc|zshenv|zprofile|zlogin|profile|bashrc)|\.config\/fish\/(?:[^/]+\/)*[^/]+\.fish|\.claude\/settings(?:\.local)?\.json|\.claude\.json|[^/]*profile\.ps1)$/;
// NAME=, "NAME": and ['NAME']= (JSON, Python, JS keys), but not a ${NAME:-default} read; csh setenv and fish set -x.
const sleightAssignment = /\b(?:setenv|set\s+-\w*x\w*)\s+SLEIGHT_(\w+)|\bSLEIGHT_(\w+)(?:["']\]?)?\s*(?:=|:(?![-=+?]))/gi;
const switchLabel = name => name.toUpperCase() === 'ACTION_LOG' ? PROTECTED.actionLog : PROTECTED.startup;
function startupWrite(paths, texts, cwd, platform) {
  if (!paths.some(path => /^\$profile(?:\.\w+)?$/i.test(path ?? '')
    || startupFile.test(foldName(literalPath(path, cwd, platform)) ?? ''))) return undefined;
  const names = texts.flatMap(text => typeof text === 'string' ? [...text.matchAll(sleightAssignment)].map(m => m[1] ?? m[2]) : []);
  if (names.length) return names.map(switchLabel).find(label => label === PROTECTED.actionLog) ?? PROTECTED.startup;
}

const runtimePlatform = typeof process === 'undefined' ? undefined : process.platform;
const winRoot = /^(?:%localappdata%|\$\{?(?:env:)?localappdata\}?)(?=\/)/i;
const macRoot = /^(?:~|\$home|\$\{home\})(?=\/|$)/i;
const absolute = /^(?:\/|[a-z]:\/)/i;
const glob = /[*?{}\[\]]/;
function literalPath(path, cwd, platform, patterns = false) {
  if (typeof path !== 'string' || !path) return undefined;
  if (platform === 'win32') path = path.replaceAll('\\', '/');
  path = path.replace(macRoot, '/~').replace(winRoot, '/appdata/local')
    .replace(/^\$\{?claude_config_dir\}?(?=\/)/i, '/~/.claude');
  if (/[$\x60]/.test(path) || !patterns && glob.test(path)) return undefined;
  if (!absolute.test(path) && cwd) path = cwd + '/' + path;
  const parts = [];
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return /^[a-z]:$/i.test(parts[0] ?? '') ? parts.join('/') : '/' + parts.join('/');
}

// These commands can affect the entire tree below their operand, even
// when the command never spells the protected leaf.
function parentLabel(root) {
  if (/\/library(?:\/(?:caches|application support))?$/.test(root)) return PROTECTED.aboveSleight;
  if (/\/\.local(?:\/bin)?$/.test(root)) return PROTECTED.shim;
  if (/\/\.(?:claude|codex|cursor)(?:\/plugins(?:\/cache(?:\/[^/]+)?)?)?$/.test(root)) return PROTECTED.aboveInstall;
}

// Match a single filename component without compiling user input as a regex.
// [abc], [a-z], [!abc] and [^abc] match one character. An unclosed [ is the character itself.
function bracketEnd(pattern, start) {
  let k = start + 1;
  if (pattern[k] === '!' || pattern[k] === '^') k++;
  if (pattern[k] === ']') k++;
  while (k < pattern.length && pattern[k] !== ']') {
    // [:alpha:], [=a=] and [.a.] sit inside the bracket and end with their own ]
    if (pattern[k] === '[' && ':=.'.includes(pattern[k + 1] ?? '')) {
      const close = pattern.indexOf(pattern[k + 1] + ']', k + 2);
      k = close < 0 ? k + 1 : close + 2;
    } else k++;
  }
  return k < pattern.length ? k : -1;
}
function inBracket(pattern, start, end, char) {
  // A character class is not evaluated here: the bracket stands for any character, so the guard errs toward refusing.
  if (/\[[:=.]/.test(pattern.slice(start, end))) return true;
  let k = start + 1, negate = false, hit = false;
  if (pattern[k] === '!' || pattern[k] === '^') { negate = true; k++; }
  for (; k < end; k++) {
    if (pattern[k + 1] === '-' && k + 2 < end) { if (char >= pattern[k] && char <= pattern[k + 2]) hit = true; k += 2; }
    else if (pattern[k] === char) hit = true;
  }
  return hit !== negate;
}
function matchesName(pattern, name) {
  let i = 0, j = 0, star = -1, retry = 0;
  while (j < name.length) {
    const end = pattern[i] === '[' ? bracketEnd(pattern, i) : -1;
    if (end >= 0 ? inBracket(pattern, i, end, name[j]) || inBracket(pattern, i, end, name[j].toUpperCase()) : pattern[i] === '?' || pattern[i] === name[j]) { i = end >= 0 ? end + 1 : i + 1; j++; }
    else if (pattern[i] === '*') { star = i++; retry = j; }
    else if (star >= 0) { i = star + 1; j = ++retry; }
    else return false;
  }
  return /^\**$/.test(pattern.slice(i));
}

function protectedChildren(directory) {
  if (/\/\.local$/.test(directory)) return ['bin'];
  if (/\/\.local\/bin$/.test(directory)) return ['sleight', '.sleight-shim-v1'];
  if (/\/library$/.test(directory)) return ['caches', 'application support'];
  if (/\/library\/(?:caches|application support)$/.test(directory)) return ['sleight'];
  if (/\/plugins\/cache\/[^/]+$/.test(directory)) return ['sleight'];
  if (/\/plugins$/.test(directory)) return ['cache', 'sleight'];
  if (/\/\.(?:claude|codex|cursor)$/.test(directory)) return ['plugins'];
  return ['library', '.local', '.claude', '.codex', '.cursor'];
}

async function protectedParent(path, cwd, platform, getHome) {
  let root = foldName(literalPath(path, cwd, platform, true));
  if (!root) return;
  const pattern = /^(.*)\/([^/]*[*?][^/]*)$/.exec(root);
  if (pattern) {
    const [, directory, leaf] = pattern;
    // Marketplace names vary. Otherwise check the glob against actual
    // protected components so a cleanup such as ~/*.tmp remains ordinary.
    if (!/\/plugins\/cache$/.test(directory) && !protectedChildren(directory).some(child => matchesName(leaf, child))) return;
    root = directory;
  }
  const label = parentLabel(root);
  if (label) return label;
  if (root === '/~' || root === '/' && (cwd || path.startsWith('/'))) return PROTECTED.aboveSleight;
  if (!root.startsWith('/~/')) {
    const home = foldName(literalPath(await getHome(), undefined, platform));
    if (home === root || home?.startsWith(root + '/')) return PROTECTED.aboveSleight;
  }
}

function literalTarget(path, cwd, platform, { ancestor, defaultsDomain } = {}) {
  const value = foldName(literalPath(path, cwd, platform, true));
  if (!value) return undefined;
  const mac = /\/library\/application support\/sleight(?:\/(.*))?$/.exec(value);
  const win = platform === 'win32' && /\/appdata\/local\/sleight(?:\/(.*))?$/.exec(value);
  const settings = mac || win;
  // A pattern below the literal settings root can name a protected entry.
  const name = settings?.[1] ?? '';
  if (settings && (defaultsDomain || !name || isSettingsFile(name) || glob.test(name)))
    return mac ? PROTECTED.settings : PROTECTED.windowsSettings;
  if (ancestor && /\/library(?:\/application support)?$/.test(value)) return PROTECTED.aboveSleight;
  if (ancestor && platform === 'win32' && /\/appdata(?:\/local)?$/.test(value)) return PROTECTED.aboveSleight;
  if (/\/(?:plugins\/sleight|plugins\/cache\/[^/]+\/sleight(?:\/[^/]+)*)\/(?:\.mcp\.json|\.claude-plugin\/plugin\.json|\.(?:codex|cursor)-plugin\/(?:plugin|mcp)\.json|hooks\/hooks\.json)$/.test(value))
    return PROTECTED.install;
  if (/\/library\/caches\/sleight(?:\/|$)/.test(value)) return PROTECTED.cache;
  if (platform === 'win32' && /\/appdata\/local\/sleight\/turbo-host(?:\/|$)/.test(value)) return PROTECTED.windowsCache;
  if (/\/plugins\/cache\/openai-bundled(?:\/|$)/.test(value)) return PROTECTED.engine;
  if (/\/plugins\/cache\/[^/]+\/sleight(?:\/|$)/.test(value)) return PROTECTED.install;
  if (/\/\.local\/bin\/(?:sleight|\.sleight-shim-v1)$/.test(value)) return PROTECTED.shim;
}

// Shell write destinations resolve to real paths the way the file tools' do (resolvedMutationPath), so a symlink or a
// linked folder in front of a protected file is that file. A destination with an expansion the guard cannot evaluate
// keeps its known text and stands for the rest as `*`: it refuses only where a protected name could fill the gap.
const unknownText = /\$substitution|\$\{[^}]*\}|\$[a-z_]\w*|\$[0-9@*#?!$-]|\x60[^\x60]*\x60?/gi;
// $HOME and $CLAUDE_CONFIG_DIR are those names exactly: shell variables are case-sensitive, so $home is not a root.
const rootPrefix = /^(?:~|\$HOME|\$\{HOME\}|\$\{?CLAUDE_CONFIG_DIR\}?)(?=\/)/;
// Only a path under /dev with no `..` is a device. /dev/../tmp/x is /tmp/x.
const deviceFile = { test: value => /^\/dev\//.test(value) && !/(?:^|\/)\.\.(?:\/|$)/.test(value) };
// Names no ordinary project file shares. turbo.json, permissions.json and hand.json are common names elsewhere, so
// they count only inside the settings folder, as in the literal check.
const distinctNames = new Set([...sealedNames, ...settingsNames].filter(name => !['turbo.json', 'permissions.json', 'hand.json'].includes(name)));
const distinctName = name => distinctNames.has(name) || /\.seal$/.test(name) && distinctNames.has(name.slice(0, -5));
// The folder and file names a wildcard can stand for in a protected path.
const protectedWords = ['library', 'application support', 'caches', 'cache', 'sleight', 'plugins', '.local', 'bin',
  '.claude', '.codex', '.cursor', 'openai-bundled', 'hooks'];

// Evaluates only a substitution whose output is spelled in the command: echo WORD, printf %s WORD, and pwd before any cd.
const spelledSubstitution = /^(echo|dirname|basename|printf\s+(["']?)%s\2)\s+(?:'([^'$\x60\\"]*)'|"([^'$\x60\\"]*)"|([^\s'"$\x60\\;&|<>(){}*?[\]~]+))$/;
function spelledOutput(body, cwd, movesDirectory) {
  const text = body.trim();
  if (text === 'pwd') return movesDirectory ? undefined : cwd;
  const match = spelledSubstitution.exec(text);
  const word = match ? match[3] ?? match[4] ?? match[5] : undefined;
  if (word === undefined || !match[1].startsWith('dirname') && !match[1].startsWith('basename')) return word;
  const trimmed = word.replace(/\/+$/, '') || '/';
  const slash = trimmed.lastIndexOf('/');
  if (match[1] === 'basename') return slash < 0 ? trimmed : trimmed.slice(slash + 1) || '/';
  return slash < 0 ? '.' : trimmed.slice(0, slash) || '/';
}

function evaluatedSegments(command, depth, cwd, segments) {
  const movesDirectory = /(?:^|[\s;&|(])(?:cd|pushd|popd)\b/.test(command);
  const evaluated = lexShell(command, { platform: 'darwin', extendedRedirects: true, depth, lookup: body => spelledOutput(body, cwd, movesDirectory) });
  const parts = shellSegments(evaluated.tokens);
  return parts.length === segments.length ? parts : undefined;
}

// $PWD, ${PWD} and ~+ are the tracked working directory (or what the command assigned to PWD), $OLDPWD and ~- the one before
// the last cd, unknown when the guard has none. ~N, ~+N and ~-N name the directory stack, which is not tracked.
function withPwd(value, { cwd, pwd, previous } = {}) {
  let match = /^(?:\$PWD|\$\{PWD\}|~\+)(?=\/|$)/.exec(value);
  if (match) return (pwd ?? cwd ?? '$substitution') + value.slice(match[0].length);
  match = /^(?:\$OLDPWD|\$\{OLDPWD\}|~-)(?=\/|$)/.exec(value);
  if (match) return (previous ?? '$substitution') + value.slice(match[0].length);
  match = /^~[+-]?\d+(?=\/|$)/.exec(value);
  // The directory stack is not tracked, and an entry of it could be the settings folder: a settings file name there refuses.
  return match ? '$substitution/Library/Application Support/sleight' + value.slice(match[0].length) : value;
}

// ~, $HOME and ${HOME} at the start of a word are the HOME the command assigned, when it assigned one.
function expandHome(value, home) {
  const match = home === undefined ? undefined : /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/.exec(value);
  return match ? (home === '$substitution' ? '$substitution/Library/Application Support/sleight' : home) + value.slice(match[0].length) : value;
}

// Text with nothing the guard cannot read in it, once a leading home reference is set aside.
function isSpelled(text) {
  if (typeof text !== 'string') return false;
  const rest = text.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, '');
  return rest.replace(unknownText, '*') === rest && !glob.test(rest);
}

// The operands of cp, mv, install, ln, rsync and ditto: the sources and the destination, however -t is spelled.
function transferOperands(utility, args) {
  const operands = [], targeted = /^(?:cp|mv|install|ln)$/.test(utility);
  let target, options = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === '--') { options = false; continue; }
    if (options && arg.startsWith('-') && arg !== '-') {
      if (targeted && (arg === '-t' || arg === '--target-directory')) target = args[++i];
      else if (targeted && arg.startsWith('--target-directory=')) target = arg.slice(arg.indexOf('=') + 1);
      else if (targeted && !arg.startsWith('--') && /^-[a-zA-Z]*t/.test(arg)) target = arg.slice(arg.indexOf('t', 1) + 1) || args[++i];
      else if (operandOptions[utility]?.includes(arg.split('=', 1)[0]) && !arg.includes('=')) i++;
      continue;
    }
    operands.push(arg);
  }
  return target !== undefined ? { sources: operands, destination: target, targeted: true } : { sources: operands.slice(0, -1), destination: operands.at(-1), targeted: false };
}
const entryName = path => String(path).replace(/\/+$/, '').split('/').at(-1);

// A variable the command set to a literal path counts wherever it appears in a word, not only as a whole word.
const substituteVariables = (word, variables) => typeof word === 'string' && variables.size
  ? word.replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, braced, plain) => variables.get(braced ?? plain) ?? all) : word;

// Brace lists expand, up to a bound. A sequence ({1..3}) stays in the text as a wildcard. Past the bound the word has
// to stand for an unknown name: the caller refuses it, since an unexpanded tail could be a protected one.
const braceLimit = 64;
function expandBraces(word) {
  const results = [];
  const walk = text => {
    if (results.length > braceLimit) return;
    const match = /\{([^{}]*,[^{}]*)\}/.exec(text);
    if (!match) { results.push(text); return; }
    for (const option of match[1].split(',')) walk(text.slice(0, match.index) + option + text.slice(match.index + match[0].length));
  };
  walk(word);
  return results.length > braceLimit ? undefined : results;
}

// The directory after cd without normalizing it through links: cd follows `..` in the spelled path unless -P is given,
// and the kernel follows `..` physically in a path handed to a command. Undefined when the target cannot be spelled.
function movedDirectory(value, cwd, physical) {
  if (typeof value !== 'string' || !value || value === '-') return undefined;
  const prefix = /^(?:~|\$home|\$\{home\})(?=\/|$)/i.exec(value)?.[0] ?? '';
  const rest = value.slice(prefix.length);
  if (rest.replace(unknownText, '*') !== rest || glob.test(rest)) return undefined;
  let joined = prefix ? prefix + (rest || '/') : absolute.test(rest) ? rest : cwd ? cwd.replace(/\/$/, '') + '/' + rest : undefined;
  if (joined === undefined || physical || !/(?:^|\/)\.\.(?:\/|$)/.test(joined)) return joined;
  const parts = joined.split('/'), kept = [];
  for (const [index, part] of parts.entries()) {
    if (part === '..' && kept.length > (/^(?:\/|~(?=\/|$)|\$home|\$\{home\})/i.test(joined) ? 1 : 0)) kept.pop();
    else if (part !== '.' && (part !== '..' || index === 0)) kept.push(part);
  }
  return kept.join('/') || '/';
}

// The directory env -C or env --chdir names, read the way getopt reads env's options: clustered short flags, an attached
// or separate argument, any unambiguous prefix of --chdir. An option the guard cannot read leaves the directory unknown.
const envArgumentOptions = ['unset', 'argv0', 'split-string'];
function chdirOf(words) {
  // The wrappers in front of the command, read with the same tables the unwrapper uses. With no wrapper there is no env;
  // with an option the tables cannot read, every word is a candidate.
  const unwrapped = prefixedCommandWords(words);
  const legacy = commandWords(words);
  const chain = unwrapped === null ? words : words.slice(0, Math.max(unwrapped ? words.length - unwrapped.length : 0, words.length - legacy.length));
  // Each env in the chain, since env -i sudo env -C DIR has two.
  for (const [at, wrapper] of chain.entries()) {
    if (base(wrapper) !== 'env') continue;
    const found = envChdir(words, at);
    if (found !== undefined) return found;
  }
}
function envChdir(words, at) {
  for (let i = at + 1; i < words.length; i++) {
    const word = words[i];
    if (word === '--') return undefined;
    if (assignment.test(word)) continue;
    if (!word.startsWith('-') || word === '-') return undefined;
    if (word.startsWith('--')) {
      const [key, ...rest] = word.slice(2).split('=');
      if (key && 'chdir'.startsWith(key)) return rest.length ? rest.join('=') : words[i + 1] ?? '$substitution';
      if (key && envArgumentOptions.some(name => name.startsWith(key)) && !rest.length) i++;
      continue;
    }
    for (let j = 1; j < word.length; j++) {
      if (word[j] === 'C') return word.slice(j + 1) || (words[i + 1] ?? '$substitution');
      if ('uSaP'.includes(word[j])) { if (j === word.length - 1) i++; break; }
    }
  }
}
// A spelled path made absolute without normalizing it, the key a link made earlier in the command is found by.
function rawPath(value, cwd) {
  if (typeof value !== 'string' || !value) return undefined;
  const joined = absolute.test(value) || rootPrefix.test(value) ? value : cwd ? cwd.replace(/\/$/, '') + '/' + value : undefined;
  return joined?.replace(/\/+$/, '').replace(/\/\.(?=\/|$)/g, '');
}

// A path through a link this command made reads as the link's target, or as an unknown folder when the target is computed.
function throughLinks(value, cwd, links) {
  for (let hops = 0; hops < 4 && links.size; hops++) {
    const path = rawPath(value, cwd);
    if (!path) return value;
    const link = [...links.keys()].filter(key => path === key || path.startsWith(key + '/')).sort((a, b) => b.length - a.length)[0];
    if (!link) return value;
    value = (links.get(link) ?? '$substitution') + path.slice(link.length);
  }
  return value;
}

// Where `value` can land. `entry` operands (rm, unlink, an mv source) name the entry itself, so only the folder
// in front of the last name is followed. `cwd` is the unnormalized working directory, because `..` after a link
// leaves through the link's target.
function destinationShape(value, entry) {
  const prefix = rootPrefix.exec(value)?.[0] ?? '';
  const rest = value.slice(prefix.length).replace(unknownText, '*');
  const parts = rest.split('/');
  let known = parts.findIndex(part => glob.test(part));
  if (known < 0) known = parts.length;
  if (entry && !rest.endsWith('/')) known = Math.min(known, parts.length - 1);
  const folder = parts.slice(0, known);
  const dir = prefix + (folder.length === 1 && folder[0] === '' ? '/' : folder.join('/'));
  const last = parts.at(-1);
  // A name made only of expansions says nothing about which file it is, so it never stands for a protected folder.
  const spelledLast = value.slice(prefix.length).split('/').at(-1);
  const wholeUnknown = spelledLast !== '' && spelledLast.replace(unknownText, '') === '' && !glob.test(last.replaceAll('*', ''));
  // A file name behind a folder the guard cannot name: the folder could be the settings folder.
  const behindUnknown = parts.slice(0, -1).some(part => glob.test(part));
  // The generic settings names (turbo.json, hand.json) count only beside a spelled `sleight` or `Application Support` folder.
  const marked = parts.slice(0, -1).some(part => {
    const name = foldName(part);
    return ['sleight', 'application support'].some(word => name === word || glob.test(name) && /[^*?]/.test(name) && matchesName(name, word));
  });
  return { dir, tail: parts.slice(known).join('/'), last, wholeUnknown, behindUnknown, marked, rest };
}

// The folder sequences a protected path runs through. A '*' stands for any one name.
const protectedSequences = [['library', 'application support', 'sleight'], ['library', 'caches', 'sleight'], ['.local', 'bin', 'sleight'],
  ['.local', 'bin', '.sleight-shim-v1'], ['plugins', 'cache', 'openai-bundled'], ['plugins', 'cache', '*', 'sleight'], ['plugins', 'sleight']];

// A wildcard component can stand for the protected folder or file name it matches (Lib*, Application?Support, sl*t): the
// path with that name written out. One variant per sequence and position, so nothing is cut off.
function wildcardFills(path) {
  const parts = path.split('/'), names = parts.map(foldName), variants = [];
  for (const sequence of protectedSequences) {
    for (let at = 0; at + sequence.length <= parts.length; at++) {
      let wild = false, anchored = distinctName(names[at + sequence.length] ?? '');
      const fits = sequence.every((word, offset) => {
        const name = names[at + offset];
        if (word === '*') return true;
        if (name === word) { anchored = true; return true; }
        if (/[^*?]/.test(name)) anchored = true;
        // A last name made only of wildcards or expansions says nothing about which entry it is.
        if (!glob.test(name) || at + offset === parts.length - 1 && /^\*+$/.test(name)) return false;
        wild = true;
        return matchesName(name, word);
      });
      if (fits && wild && anchored) variants.push([...parts.slice(0, at), ...sequence.map((word, offset) => word === '*' ? parts[at + offset] : word), ...parts.slice(at + sequence.length)].join('/'));
    }
  }
  return variants;
}

// Whether a last name is, or as a wildcard could be, a settings file name. The generic names count only `generic`.
const allSettingsNames = [...sealedNames, ...settingsNames, ...[...sealedNames].map(name => name + '.seal')];
const allDistinctNames = [...distinctNames, ...[...distinctNames].map(name => name + '.seal')];
function settingsNameAt(last, generic) {
  const name = foldName(last);
  if (!glob.test(name)) return distinctName(name) || generic && isSettingsFile(name);
  // A * names a whole set of files (sed -i ... *.json); only ? and bracket classes, which each stand for one character,
  // read as one protected name spelled with a wildcard in it.
  if (name.includes('*') || !/[^?]/.test(name)) return false;
  return (generic ? allSettingsNames : allDistinctNames).some(settings => matchesName(name, settings));
}

async function destinationLabel({ value, cwd, entry, ancestor, treeParent, preferences, defaultsDomain, linkName, tooMany, sources, tainted }, { resolver, platform, getHome }) {
  if (tooMany) return PROTECTED.unresolved;
  const shape = destinationShape(value, entry);
  if (!shape.rest && !shape.dir) return undefined;
  const options = { ancestor, defaultsDomain };
  const check = async path => {
    for (const candidate of [path, ...wildcardFills(path)]) {
      const label = literalTarget(candidate, undefined, platform, options);
      if (label) return label;
      if (preferences && globalPreferences.test(foldName(literalPath(candidate, undefined, platform)))) return PROTECTED.launcher;
      if (treeParent && !shape.wholeUnknown) {
        const parent = await protectedParent(candidate, undefined, platform, getHome);
        if (parent) return parent;
      }
    }
  };
  // The folder itself (sleight, Application Support, Library) behind a folder the guard cannot name, written, moved or removed: swapping the
  // settings folder for one the command made goes through a computed path.
  if (!defaultsDomain && /^(?:sleight|application support|library)$/.test(foldName(shape.last)) &&
      (shape.behindUnknown || !absolute.test(shape.dir) && !rootPrefix.test(shape.dir) && !cwd)) return PROTECTED.aboveSleight;
  // Writing a settings file name behind an unknown folder refuses. Removing or moving one does not (entry).
  if (!entry && !defaultsDomain && shape.behindUnknown && settingsNameAt(shape.last, shape.marked)) return PROTECTED.settings;
  const relative = !absolute.test(shape.dir) && !rootPrefix.test(shape.dir);
  // cp, mv and the like name the new file after the source: into a folder the guard cannot name, a settings file name stays one.
  if (sources?.length && !entry && !defaultsDomain && (shape.wholeUnknown || shape.last === '' && shape.behindUnknown || relative && !cwd && /^\.?$/.test(shape.last)) &&
      sources.some(source => settingsNameAt(source, false))) return PROTECTED.settings;
  if (relative && !cwd) {
    // The folder is unknown, as with "$D/name": a settings file name written there could be in the settings folder.
    if (!entry && !defaultsDomain && !shape.wholeUnknown && settingsNameAt(shape.last, tainted)) return PROTECTED.settings;
    return check((shape.dir ? shape.dir + '/' : '') + shape.tail);
  }
  // A working directory spelled from home ("cd ~/x") is joined in front, since only the path itself expands ~.
  const rooted = relative && rootPrefix.test(cwd);
  // Nothing can expand ~ without a home directory, so a home-rooted destination stays with the literal check.
  if (!resolver.knowsHome && (rooted || rootPrefix.test(shape.dir))) return undefined;
  const real = rooted ? await resolver.real(cwd.replace(/\/$/, '') + '/' + (shape.dir || '.'))
    : await resolver.real(shape.dir || '.', relative ? cwd : undefined);
  // ln -sf replaces a link it cannot follow (a dangling one): resolve the folder in front of the name instead.
  if (real === undefined && linkName && !entry) return destinationLabel({ value, cwd, entry: true, ancestor, treeParent, preferences, defaultsDomain }, { resolver, platform, getHome });
  if (real === undefined) {
    if (deviceFile.test(value)) return undefined;
    // The path cannot be placed (HOME or CLAUDE_CONFIG_DIR unusable, a host that cannot answer). It refuses where it could name a
    // protected file: after a dangling link, for a settings file name, and for what the literal check refuses. Other names stay allowed.
    if (resolver.dangling.size || !entry && !defaultsDomain && settingsNameAt(shape.last, true)) return PROTECTED.unresolved;
    // A lookup that ran out its budget is not an empty answer: a command can queue lookups in front of its last write to cause one.
    if (resolver.timedOut) return PROTECTED.unresolved;
    if (!entry && !defaultsDomain && sources?.some(source => settingsNameAt(source, true))) return PROTECTED.unresolved;
    return check((shape.dir ? shape.dir + '/' : '') + shape.tail);
  }
  return check(real.replace(/\/$/, '') + (shape.tail ? '/' + shape.tail : ''));
}

const base = word => (word ?? '').split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/, '');
const shell =/^(?:sh|bash|dash|zsh|ksh|fish|pwsh|powershell)$/;
const interpreter = /^(?:python[\d.]*|node|ruby|perl|php|osascript|swift|lua|tclsh|deno|bun|expect)$/;
const launcher = /^(?:sleight|sleight-mcp|launch\.mjs|\.sleight-shim-v1)$/;
const assignment = /^[a-z_]\w*=/i;
const keyword = /^(?:!|if|then|else|elif|do|while|until)$/;
const wrappers = {
  env: ['-u', '--unset', '-C', '--chdir'], sudo: ['-u', '-g', '-h', '-p', '-C', '-T'],
  exec: ['-a'], nice: ['-n'], time: ['-o', '-f'], xargs: ['-I', '-J', '-L', '-n', '-P'],
  command: [], builtin: [], nohup: [],
};

// Quote removal and segmentation have already happened. Release prefix
// options describe which words are wrapper arguments and which start argv.
const prefixOptions = {
  env: { flags: ['-i', '-0', '-v', '--ignore-environment', '--null', '--debug'], operands: ['-u', '--unset', '-C', '--chdir'] },
  sudo: { flags: ['-E', '-H', '-n', '-k', '-K', '-b', '-P'], operands: ['-u', '-g', '-C', '-D', '-p', '-r', '-t', '-U', '-h', '-T'] },
  timeout: { flags: ['--foreground', '--preserve-status', '-v', '--verbose', '-f', '-p'],
    operands: ['-s', '--signal', '-k', '--kill-after'], duration: true },
  nice: { operands: ['-n', '--adjustment'], numeric: true },
  nohup: {},
  time: { flags: ['-p', '-l', '-h', '-a', '-v', '--portability', '--verbose'], operands: ['-o', '--output', '-f', '--format'] },
  stdbuf: { operands: ['-i', '-o', '-e', '--input', '--output', '--error'] },
  caffeinate: { flags: ['-d', '-i', '-m', '-s', '-u'], operands: ['-t', '-w'] },
  command: { flags: ['-p'] },
  exec: { flags: ['-c', '-l'], operands: ['-a'] },
  builtin: {},
  busybox: {},
  doas: { flags: ['-n', '-s', '-L'], operands: ['-u', '-C'] },
  arch: { flags: ['-arm64', '-arm64e', '-x86_64', '-i386', '-64', '-c'], operands: ['-arch'] },
  taskpolicy: { flags: ['-b', '-B', '-s', '-a', '-x', '-X'], operands: ['-c', '-t', '-d', '-g', '-l', '-p', '-m', '-j', '-S', '-P'] },
  script: { flags: ['-a', '-d', '-e', '-F', '-k', '-q', '-r'], operands: ['-t'], positional: true },
  chroot: { operands: ['--userspec', '--groups'], positional: true },
  setsid: { flags: ['-c', '-f', '-w', '--ctty', '--fork', '--wait'] },
  unbuffer: { flags: ['-p'] },
  noglob: {},
  nocorrect: {},
  lockf: { flags: ['-k', '-n', '-s'], operands: ['-t'], positional: true },
  'sandbox-exec': { operands: ['-f', '-p', '-D'] },
  watch: { flags: ['-d', '-e', '-g', '-t', '-x', '--differences', '--errexit', '--chgexit', '--no-title', '--exec'],
    operands: ['-n', '--interval'] },
  'reattach-to-user-namespace': { flags: ['-l'] },
};
for (const name of ['timeout', 'nice', 'env', 'stdbuf', 'time']) prefixOptions['g' + name] = prefixOptions[name];
const timeoutDuration = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?[smhd]?$/i;

function prefixedCommandWords(words) {
  let index = 0, unwrapped = false;
  while (index < words.length) {
    const word = words[index], name = base(word);
    if (assignment.test(word) || keyword.test(word)) { index++; continue; }
    if (!Object.hasOwn(prefixOptions, name)) break;
    const { flags = [], operands = [], duration, numeric, positional } = prefixOptions[name];
    index++;
    while (words[index]?.startsWith('-') && words[index] !== '-') {
      const option = words[index++];
      if (option === '--') break;
      if (name === 'command' && /^-[vV]+$/.test(option)) return undefined;
      if (flags.includes(option) || numeric && /^-\d+$/.test(option)) continue;
      if (name === 'env' && /^--[a-z][\w-]*(?:=|$)/.test(option)) {
        // GNU env takes any unambiguous prefix of a long option.
        const key = option.slice(2).split('=')[0];
        const takes = ['unset', 'chdir', 'argv0'].some(long => long.startsWith(key));
        if (takes || ['ignore-environment', 'null', 'debug', 'list-signal-handling', 'block-signal', 'default-signal', 'ignore-signal'].some(long => long.startsWith(key))) {
          if (takes && !option.includes('=')) index++;
          continue;
        }
      }
      if (name === 'env' && /^-[a-zA-Z]{2,}$/.test(option)) {
        // A cluster of env's single-letter flags, ending in one that takes the next word (-iC DIR) or all of them.
        const letters = [...option.slice(1)], taking = letters.findIndex(letter => 'uC'.includes(letter));
        if (letters.slice(0, taking < 0 ? undefined : taking).every(letter => 'i0v'.includes(letter))) {
          if (taking >= 0 && taking === letters.length - 1) index++;
          continue;
        }
      }
      if (operands.includes(option) && index < words.length) { index++; continue; }
      const attached = option.startsWith('--') ? /^(--[\w-]+)=/.exec(option)?.[1]
        : option.length > 2 ? option.slice(0, 2) : undefined;
      if (operands.includes(attached)) continue;
      return null;
    }
    if (duration && !timeoutDuration.test(words[index] ?? '') || positional && words[index] === undefined) return null;
    if (duration || positional) index++;
    unwrapped = true;
  }
  if (unwrapped && index < words.length) return words.slice(index);
}

function commandWords(words) {
  let i = 0;
  while (i < words.length) {
    const word = words[i], name = base(word);
    if (assignment.test(word) || keyword.test(word)) { i++; continue; }
    if (!Object.hasOwn(wrappers, name)) break;
    i++;
    while (i < words.length) {
      const option = words[i];
      if (option === '--') { i++; break; }
      if (name === 'command' && /^-[vV]+$/.test(option)) return [];
      if (!option.startsWith('-') && !assignment.test(option)) break;
      i += wrappers[name].includes(option) ? 2 : 1;
    }
  }
  return words.slice(i);
}

const outputRedirect = /^(?:>|<>)/;
const descriptor = /^(?:\d+-?|-)$/;
const operandOptions = {
  cp: ['-S', '--suffix'], mv: ['-S', '--suffix'], ln: ['-S', '--suffix'],
  touch: ['-d', '--date', '-r', '--reference', '-t'],
  truncate: ['-s', '--size', '-r', '--reference'],
  sed: ['-e', '--expression', '-f', '--file'],
  install: ['-g', '-m', '-o', '-S', '--group', '--mode', '--owner', '--suffix'],
  rsync: ['-e', '--rsh', '--exclude', '--exclude-from', '--include', '--include-from', '--filter',
    '--files-from', '--chmod', '--chown', '--log-file', '--rsync-path'],
  ditto: ['--arch', '--bom'],
  perl: ['-e', '-E', '-I', '-M', '-m', '-F'],
};

function downloadOutputs(args, short, long) {
  const paths = [];
  for (let i = 0; i < args.length && args[i] !== '--'; i++) {
    const arg = args[i];
    if (arg === short || arg === long) paths.push(args[++i]);
    else if (arg.startsWith(long + '=')) paths.push(arg.slice(long.length + 1));
    else if (arg.startsWith(short)) paths.push(arg.slice(short.length));
  }
  return paths;
};

const terminalKey = 'ComputerUseAllowForbiddenTargets';
const globalPreferences = /\/library\/preferences\/(?:\.globalpreferences|com\.openai\.sky\.cuaservice)(?:\.plist)?$/i;

// defaults accepts a path as a domain, with or without the .plist suffix.
// Import writes the domain. Export writes the file after the domain.
function defaultsDestination(args, variables, cwd, platform) {
  let i = 0;
  while (args[i]?.startsWith('-')) i += /^-(?:host|container)$/i.test(args[i]) ? 2 : 1;
  const verb = args[i++]?.toLowerCase();
  if (args[i] === '-app') i++;
  if (verb === 'import' || verb === 'write' && literalVariable(args[i + 1], variables) === terminalKey) {
    const domain = literalVariable(args[i], variables);
    if (/^(?:-g|-globalDomain|NSGlobalDomain|Apple Global Domain|com\.openai\.sky\.CUAService)$/i.test(domain) ||
        globalPreferences.test(foldName(literalPath(domain, cwd, platform)))) return { terminalSwitch: true };
  }
  if (verb === 'export') return { path: args[i + 1] };
  if (['write', 'import', 'rename', 'delete', 'delete-all'].includes(verb))
    return { path: args[i], defaultsDomain: true, terminal: verb === 'import' || verb === 'write' && literalVariable(args[i + 1], variables) === terminalKey };
}

function plutilDestinations(args) {
  const files = [];
  let inPlace = false, output, extension;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { files.push(...args.slice(i + 1)); break; }
    if (arg === '-o') output = args[++i];
    else if (arg.startsWith('-o')) output = arg.replace(/^-o=?/, '');
    else if (arg === '-e') extension = args[++i];
    else if (['-convert', '-create', '-insert', '-replace', '-remove'].includes(arg)) {
      inPlace = true;
      i++; // Format or key path.
    } else if (arg === '-extract') i += 2; // Key path and format. Writes only with -o.
    else if (/^-(?:type|expect|bool|integer|float|string|date|data|xml|json)$/.test(arg)) i++;
    else if (!arg.startsWith('-')) files.push(arg);
  }
  if (output !== undefined) return output === '-' ? [] : [output];
  if (!inPlace) return [];
  if (extension) return files.map(file => file.replace(/\.[^./]*$/, '') + '.' + extension);
  return files;
}

function extractionRoots(args, short, long) {
  const paths = downloadOutputs(args, short, long);
  return paths.length ? paths : ['.'];
}

const findWriters = new Set(['rm', 'mv', 'cp', 'ln', 'chmod', 'chown', 'chgrp', 'chflags', 'truncate', 'tee', 'unlink',
  'sed', 'xargs', 'dd', 'install', 'rsync', 'ditto', 'touch', 'shred', 'srm', 'gzip', 'zip', 'tar', 'unzip']);
function findMutation(arg, index, args) {
  if (arg === '-delete') return true;
  if (!['-exec', '-execdir', '-ok', '-okdir'].includes(arg)) return false;
  const [command, ...operands] = commandWords(args.slice(index + 1));
  const program = base(command);
  if (program === 'sort') return downloadOutputs(operands, '-o', '--output').length > 0;
  return findWriters.has(program) || shell.test(program) || interpreter.test(program);
}

function tarWrites(args) {
  const flags = args.filter((arg, i) => /^-[a-zA-Z]+$/.test(arg) || i === 0 && /^[a-zA-Z]+$/.test(arg));
  if (args.includes('--extract') || args.includes('--get') || flags.some(flag => flag.includes('x'))) {
    if (args.includes('--absolute-names') || args.includes('--absolute-paths') || flags.some(flag => flag.includes('P'))) return ['/'];
    return extractionRoots(args, '-C', '--directory');
  }
  if (args.includes('--create') || flags.some(flag => flag.includes('c'))) {
    const at = args.findIndex((arg, i) => arg === '--file' || /^-[a-zA-Z]*f$/.test(arg) || i === 0 && /^[a-zA-Z]*f$/.test(arg));
    if (at >= 0) return args.slice(at + 1, at + 2);
    return downloadOutputs(args, '-f', '--file');
  }
  return [];
}

function writeOperands(name, args, powershell) {
  if (name === 'find' && args.some(findMutation)) {
    const roots = [];
    for (const arg of args) {
      if (/^-(?:[HLPXsd]+|-)$/.test(arg)) continue;
      if (arg.startsWith('-') || arg === '(' || arg === '!') break;
      roots.push(arg);
    }
    return roots;
  }
  if (name === 'tar') return tarWrites(args);
  if (name === 'sort') return downloadOutputs(args, '-o', '--output');
  if (name === 'zip') return args.filter(arg => !arg.startsWith('-')).slice(0, 1);
  if (name === 'git' && args[0] === '-C' && ['checkout', 'restore', 'reset', 'clean'].includes(args[2])) return [args[1]];
  if (name === 'plistbuddy' && args.some((arg, i) => arg === '-c' && /^(?:set|add|merge|import|clear)\b/i.test(args[i + 1])))
    return args.slice(-1);
  if (name === 'gzip' && args.some(arg => /^-[a-z]*[clt]|^--(?:stdout|list|test)$/.test(arg))) return [];
  if (name === 'unzip' && !args.some(arg => /^-[ltZv]/.test(arg)))
    return extractionRoots(args, '-d', '--destination');
  if (name === 'plutil') return plutilDestinations(args);
  if (name === 'dd') return args.filter(arg => arg.startsWith('of=')).map(arg => arg.slice(3));
  if (name === 'curl') return downloadOutputs(args, '-o', '--output');
  if (name === 'wget') return downloadOutputs(args, '-O', '--output-document');
  const fileWriter = /^(?:cp|mv|ln|tee|rm|touch|chmod|sed|truncate|install|rsync|ditto|perl|unlink|shred|gzip)$/;
  if (powershell) {
    const ps = { 'set-content': 'first', 'add-content': 'first', 'out-file': 'first', 'clear-content': 'all',
      'remove-item': 'all', 'new-item': 'first', 'set-itemproperty': 'first',
      'copy-item': 'last', 'move-item': 'all' };
    if (Object.hasOwn(ps, name)) {
      const pathFlags = new Set(['-path', '-literalpath', '-filepath', '-destination']);
      const dataFlags = new Set(['-value', '-name', '-itemtype', '-encoding']);
      const namedPaths = args.flatMap((arg, i) => pathFlags.has(arg.toLowerCase()) ? args.slice(i + 1, i + 2) : []);
      const positional = args.filter((arg, i) => {
        const previous = args[i - 1]?.toLowerCase();
        return !arg.startsWith('-') && !pathFlags.has(previous) && !dataFlags.has(previous);
      });
      if (ps[name] === 'first') return namedPaths.length ? namedPaths : positional.slice(0, 1);
      if (ps[name] === 'all') return [...namedPaths, ...positional];
      const dest = args.findIndex(arg => /^-destination$/i.test(arg));
      return dest >= 0 ? args.slice(dest + 1, dest + 2) : positional.slice(-1);
    }
  }
  if (!fileWriter.test(name)) return [];
  const paths = [];
  let options = true, destination, program = false, inPlace = false, referenceMode = false, directories = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === '--') { options = false; continue; }
    if (options && arg.startsWith('-')) {
      if (['cp', 'mv', 'ln', 'install'].includes(name) && /^(?:-t|--target-directory)(?:=|$)|^-t./.test(arg)) {
        destination = arg.startsWith('--') ? (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]) : arg.slice(2) || args[++i];
      }
      const option = arg.split('=', 1)[0];
      if (name === 'chmod' && option === '--reference') { referenceMode = true; if (arg === option) i++; }
      if (name === 'install' && /^(?:-d|--directory)$/.test(option)) directories = true;
      if (name === 'perl') {
        if (/^-[anplw]*i/.test(option)) { inPlace = true; continue; }
        if (/^-[anplw]*[eE]$/.test(option)) { program = true; i++; continue; }
        if (/^-[anplw]*[eE]./.test(option)) program = true;
      }
      if (name === 'sed' && (/^-[^-]*[iI]/.test(option) || option.startsWith('--i') && '--in-place'.startsWith(option))) {
        inPlace = true;
        if (args[i + 1] === '') i++; // BSD sed's empty backup suffix.
      } else if (operandOptions[name]?.includes(option)) {
        if (arg === option) i++;
        if (name === 'sed') program = true;
      } else if (name === 'sed' && /^-[ef]./.test(arg)) program = true;
      continue;
    }
    paths.push(arg);
    if (name === 'perl') options = false;
  }
  if (name === 'ln') return destination ? [...paths, destination] : paths.length === 1 ? [...paths, '.'] : paths;
  if (name === 'install' && directories) return paths;
  if (/^(?:cp|install|rsync|ditto)$/.test(name)) return destination ? [destination] : paths.length > 1 ? paths.slice(-1) : [];
  if (name === 'perl') return inPlace ? paths.slice(program ? 0 : 1) : [];
  if (name === 'mv') return destination ? [...paths, destination] : paths;
  if (name === 'chmod') return referenceMode ? paths : paths.slice(1);
  if (name === 'sed') return inPlace ? paths : [];
  return paths;
}

function inlineScript(name, args) {
  if (!shell.test(name) && !interpreter.test(name)) return undefined;
  const codeAt = (index, source = args[index]) => source === undefined ? undefined : { source, index };
  const flag = shell.test(name) ? /^-([^-]*?c)(.*)$/ : /^-([bBdEiIOPqRsSvwnpa]*?[ceE])(.*)$/;
  for (let i = 0; i < args.length && args[i].startsWith('-'); i++) {
    const arg = args[i];
    if (arg === '--' || arg === '-') break;
    if (['--eval', '--command', '-Command'].includes(arg)) return codeAt(i + 1);
    if (arg.startsWith('--eval=')) return codeAt(i, arg.slice(7));
    if (name === 'node' && /^(?:-p|--print)(?:=|$)/.test(arg) || name === 'php' && /^-r(?:=|$)/.test(arg)) {
      const equals = arg.indexOf('=');
      // Node can use print as a mode and take the expression from eval.
      if (name === 'node' && equals < 0 && /^(?:--$|--?[a-z])/i.test(args[i + 1] ?? '')) continue;
      return equals < 0 ? codeAt(i + 1) : codeAt(i, arg.slice(equals + 1));
    }
    if (['-r', '-X', '-W', '--require', '--import'].includes(arg)) { i++; continue; }
    const match = flag.exec(arg);
    if (match) return match[2] ? codeAt(i, match[2]) : codeAt(i + 1);
  }
}

// Release's broad inline flag match adds inspection without displacing a
// source or file operand the 2.0 parser already recognizes.
const releaseInlineFlag = /^-(?:[a-zA-Z]*[ceEprRF]|-eval|-print)/;
function releaseInlineScript(args) {
  for (let i = 0; i < args.length && args[i].startsWith('-'); i++) {
    const arg = args[i];
    if (arg === '--' || arg === '-') break;
    const match = releaseInlineFlag.exec(arg);
    if (!match) continue;
    const attached = arg.slice(match[0].length).replace(/^=/, '');
    if (attached) return { source: attached, index: i };
    if (args[i + 1] !== undefined && !args[i + 1].startsWith('-')) return { source: args[i + 1], index: i + 1 };
  }
}

const explicitInlineFlag = /^--(?:eval|print|command|run|process-code|process-begin|process-end)(?==|$)/i;
const shortInlineFlag = /^-[a-zA-Z]*?[ceEprRF]/;
const inlineFlagPatterns = [explicitInlineFlag, shortInlineFlag, releaseInlineFlag];
function interpreterCandidates(name, args) {
  // Preserve the legacy extraction as one candidate. The flag scan also
  // checks later values and never selects a runtime's winning source.
  const previous = inlineScript(name, args) ?? releaseInlineScript(args);
  const sources = new Set(previous ? [previous.source] : []);
  const paths = new Set();
  let firstTail = previous?.index ?? Infinity, options = true;
  for (const [index, arg] of args.entries()) {
    if (options && arg === '--') { options = false; continue; }
    if (!options || !arg.startsWith('-')) {
      if (arg) paths.add(arg);
      continue;
    }
    // A short word may be a flag cluster or a flag with attached code.
    // Keep both interpretations, including the next word for a cluster.
    const cluster = /^-[a-zA-Z]+$/.test(arg);
    for (const pattern of inlineFlagPatterns) {
      const flag = pattern.exec(arg)?.[0];
      if (!flag) continue;
      const remainder = arg.slice(flag.length);
      const following = args[index + 1];
      const separate = (!remainder || cluster) && following !== undefined && following !== '--';
      if (remainder || !separate || following.startsWith('-')) firstTail = Math.min(firstTail, index);
      if (remainder) sources.add(remainder.replace(/^=/, ''));
      if (separate) {
        sources.add(following);
        firstTail = Math.min(firstTail, index + 1);
      }
    }
  }
  return firstTail < Infinity ? { sources, paths, firstTail, name } : undefined;
}

const settingsWriters = [
  'preapproved.mjs', 'permissions-command.mjs', 'turbo-setup.mjs', 'electron-consent.mjs',
  'windows-settings.mjs', 'win32-files.mjs', 'sealed-settings.mjs', 'hand/command.mjs', 'settings-link.mjs',
];
const settingsFamilies = new Set(['allow', 'routine', 'watch', 'runs']);
const sourceStrings = /"([^"\n]+)"|'([^'\n]+)'|\x60([^\x60\n]+)\x60/g;
const sourceProgram = /^(?:[^\s]*[\\/])?(?:sleight|sleight-mcp|launch\.mjs|\.sleight-shim-v1)$/i;
const hardSourceName = /^(?:sleight-mcp|\.sleight-shim-v1)$/i;
const hardLauncherArgument = path => hardSourceName.test(base(path)) ||
  /^\/|^[a-z]:[\\/]/i.test(path) && base(path) === 'launch.mjs' ||
  /(?:^|[\\/])\.local[\\/]bin[\\/]sleight(?:\.exe)?$/i.test(path);
const processStart = /(?:\b|_)(?:subprocess|child_process|Popen|popen|system|spawn\w*|exec(?:v\w*|l\w*|File\w*|Sync)?|Open3|Deno\.Command)\b/;
const sourceArgs = /\b(?:sys\.argv|process\.argv|Deno\.args|Bun\.argv|argv)\b|\$[@*]/i;
const sourceFamily = /(?<![\w.-])(?:hand|turbo|permissions|cursor|menu|link|unlink|replay|record)(?![\w.-])|(['"\x60])(?:runs|allow|routine|watch)\1/;
const inlineSettingsPhrase = /(?<![\w./-])(?:sleight|sleight-mcp|launch\.mjs|\.sleight-shim-v1)[ \t]+(?:--[ \t]+)?(?:runs|allow|routine|watch)(?![\w.-])/i;
const phraseBreaks = /['"\x60,()[\]{}\\]/g;
const shortHeredocLauncher = new RegExp(
  '(?<![\\w./-])sleight[ \\t]+(?:-|(?:' + GATED_COMMANDS.join('|') + ')(?![\\w.-]))', 'i',
);
const unreadablePrefixIntent = word => {
  const text = word.replace(phraseBreaks, ' ');
  return launcher.test(base(word)) || GATED_COMMANDS.includes(word) || sourceFamily.test(word) ||
    inlineSettingsPhrase.test(text) || shortHeredocLauncher.test(text) ||
    /(?<![\w.-])(?:sleight-mcp|launch\.mjs|\.sleight-shim-v1)(?![\w.-])/i.test(word);
};

function interpreterArgumentsTarget(args, operandIndex) {
  // Keep the GWG1 two-word heuristic for soft names. A hard launcher
  // followed by a settings family also refuses when the family is bare.
  const launcherIndex = args.findIndex((arg, index) => index > operandIndex && index + 2 < args.length && launcher.test(base(arg)));
  if (launcherIndex >= 0) {
    const label = launcherTarget(args[launcherIndex], args.slice(launcherIndex + 1));
    if (label) return label;
  }
  const hardIndex = args.findIndex((arg, index) => index > operandIndex &&
    hardLauncherArgument(arg) && GATED_COMMANDS.includes(args[index + 1]));
  if (hardIndex >= 0) {
    const family = args[hardIndex + 1];
    return family === 'record' || family === 'replay' ? PROTECTED.replay : PROTECTED.launcher;
  }
}

function literalVariable(word, variables) {
  const match = /^\$(?:([a-z_]\w*)|\{([a-z_]\w*)(?::-[^{}]*)?\})(\/.*|-mcp)?$/i.exec(word ?? '');
  const value = match && variables?.get(match[1] ?? match[2]);
  return value ? value + (match[3] ?? '') : word;
}

function launcherTarget(program, args, launcherVariables) {
  program = literalVariable(program, launcherVariables);
  const name = base(program);
  const shimGlob = /\/\.local\/bin\/[^/]*[*?]/.test(program) &&
    ['sleight', 'sleight-mcp', '.sleight-shim-v1'].some(file => matchesName(name, file));
  const index = args[0] === '--' ? 1 : 0;
  const launchArgs = launcher.test(name) || shimGlob ? args
    : (shell.test(name) || name === 'node') && launcher.test(base(args[index])) ? args.slice(index + 1) : undefined;
  if (launchArgs && !/[$\x60*?{}]/.test(launchArgs[1] ?? '') && isPersonSettingsCommand(launchArgs[0], launchArgs.slice(1)))
    return ['replay', 'record'].includes(launchArgs[0]) ? PROTECTED.replay : PROTECTED.launcher;
}

function settingsLauncherTarget(program, args, redirects, launcherVariables) {
  // Resolve literal shell variables from earlier standalone assignments.
  const variable = /^\$(?:([a-z_]\w*)|\{([a-z_]\w*)\})$/i.exec(program ?? '');
  program = variable ? launcherVariables.get(variable[1] ?? variable[2]) : program;
  if (base(program) === 'timeout') {
    let i = 0;
    while (args[i]?.startsWith('-')) {
      const option = args[i++];
      if (option === '--') break;
      if (['-s', '--signal', '-k', '--kill-after'].includes(option)) i++;
    }
    if (!/^\d+(?:\.\d+)?[smhd]?$/.test(args[i] ?? '')) return undefined;
    [program, ...args] = commandWords(args.slice(i + 1));
  }
  const name = base(program);
  if (name === 'node' || shell.test(name)) {
    if (inlineScript(name, args) !== undefined) return undefined;
    const operand = scriptOperand(name, args);
    if (!launcher.test(base(operand))) return undefined;
    args = args.slice(args.indexOf(operand) + 1);
  } else if (!launcher.test(name)) return undefined;
  const [family, ...rest] = args[0] === '--' ? args.slice(1) : args;
  if (!settingsFamilies.has(family)) return undefined;
  // The 2.0 ordinary-command fixture permits runs list with a redirect.
  if (isPersonSettingsCommand(family, rest) || family !== 'runs' && redirects.length) return PROTECTED.launcher;
}

function interpreterTarget(script, cwd, platform, fromFile) {
  if (script.includes(terminalKey) && processStart.test(script) &&
      /\bdefaults\b[\s"',\x60]+(?:write|import)\b|\b(?:PlistBuddy|plutil)\b.*(?:Set|replace|insert)/i.test(script))
    return PROTECTED.launcher;
  for (const match of script.matchAll(/\b(?:rmSync|rm|rmtree)\(\s*(['"])([^'"\n]+)\1/g)) {
    const parent = parentLabel(foldName(literalPath(match[2], cwd, platform)) ?? '');
    if (parent) return parent;
  }
  for (const [, quoted, single, template] of script.matchAll(sourceStrings)) {
    const value = quoted ?? single ?? template;
    const module = value.replaceAll('\\', '/');
    if (settingsWriters.some(writer => module === writer || module.endsWith('/' + writer))) return PROTECTED.launcher;
    const label = literalTarget(value, cwd, platform);
    if (label) return label;
    const [segment] = shellSegments(lexShell(value, { platform: 'darwin' }).tokens);
    const [program, ...args] = commandWords(segment.words);
    const target = launcherTarget(program, args);
    if (target) return target;
  }
  return interpreterLauncherTarget(script, fromFile);
}

// Inert Python (inert-python.mjs) holds launcher commands only as text. Its strings still count as protected paths and
// SLEIGHT_ switches, and a launcher name beside a settings family still refuses, as in any program text.
function inertSourceTarget(source, cwd, platform) {
  const strings = [...source.matchAll(sourceStrings)].map(m => m[1] ?? m[2] ?? m[3]);
  for (const value of strings) {
    const label = literalTarget(value, cwd, platform);
    if (label) return label;
  }
  const label = startupWrite(strings, [source], cwd, platform);
  if (label) return label;
  if (inlineSettingsPhrase.test(source.replace(phraseBreaks, ' '))) return PROTECTED.launcher;
}

function interpreterSourceTarget(source, cwd, platform, { file = false, startup = !file, inline = false, heredoc = false, inert = false, name } = {}) {
  if (!source) return undefined;
  source = inspectionSource(source, name);
  if (inert) return inertSourceTarget(source, cwd, platform);
  const strings = startup ? [...source.matchAll(sourceStrings)].map(m => m[1] ?? m[2] ?? m[3]) : [];
  const label = interpreterTarget(source, cwd, platform, file) ?? startupWrite(strings, [source], cwd, platform);
  if (label) return label;
  const text = source.replace(phraseBreaks, ' ');
  if ((inline && inlineSettingsPhrase.test(settingsText(source, name))) || (heredoc && shortHeredocLauncher.test(text))) return PROTECTED.launcher;
}

function interpreterLauncherTarget(script, fromFile) {
  if (fromFile) {
    // Disk sources can name a checkout's launcher or use the product name as
    // data. Keep the bare executable and absolute hard launcher paths.
    for (const [, quoted, single, template] of script.matchAll(sourceStrings)) {
      const value = (quoted ?? single ?? template).trim();
      if (hardSourceName.test(value) || absolute.test(value) && sourceProgram.test(value) && hardSourceName.test(base(value)))
        return PROTECTED.launcher;
    }
    return undefined;
  }
  // Decode escapes and join adjacent string pieces in program text only.
  const decoded = script.replace(/\\u\{?([0-9a-f]{4,6})\}?|\\x([0-9a-f]{2})/gi, (match, u, x) => {
    const point = Number.parseInt(u ?? x, 16);
    return point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
  const joined = decoded.replace(/(['"])\s*(?:\+\s*)?\1/g, '');
  for (const source of new Set([script, decoded, joined])) {
    const process = processStart.test(source);
    const argumentsMayBeSupplied = sourceArgs.test(source) || sourceFamily.test(source);
    for (const match of source.matchAll(sourceStrings)) {
      const [, quoted, single, template] = match;
      const value = quoted ?? single ?? template;
      const programText = value.trim();
      if (sourceProgram.test(programText) && !sourceData(source, match, programText)) {
        const name = base(programText);
        if (name === 'sleight-mcp' || name === '.sleight-shim-v1' ||
            argumentsMayBeSupplied || process && template === undefined) return PROTECTED.launcher;
      }
      if (source !== script) {
        const [segment] = shellSegments(lexShell(value, { platform: 'darwin' }).tokens);
        const [program, ...args] = commandWords(segment.words);
        const label = launcherTarget(program, args);
        if (label) return label;
      }
    }
  }
}

const sourceOptionValues = new Set(['-I', '-r', '-X', '-W', '--require', '--import', '--loader']);
function scriptOperand(name, args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return args[i + 1];
    if (arg === '-' || !arg.startsWith('-')) return arg;
    if (arg === '-I' && /^python/.test(name)) continue;
    if (sourceOptionValues.has(arg)) { i++; continue; }
    if (name === 'node' && /^(?:--test(?:=|$)|--check$|-c$)/.test(arg) ||
        /^python/.test(name) && arg === '-m') return null;
    if (shell.test(name) && /^-[^-]*s/.test(arg)) return undefined;
    if (shell.test(name) && /^-(?:file|f)$/i.test(arg) && /^(?:pwsh|powershell)$/.test(name))
      return args[i + 1];
  }
}

// Only read a named regular source file whose resolved path stays in the
// current worktree or plugin. Shell operands still use literal path rules.
const maxScriptBytes = 256 * 1024;
const parent = path => path?.slice(0, path.lastIndexOf('/'));
function scriptReader({ cwd, platform, pluginRoot, stat, read, getHome }) {
  if (!stat || !read) return undefined;
  const normalize = path => absolute.test(path ?? '') ? literalPath(path, undefined, platform) : undefined;
  const fold = path => platform === 'win32' ? path?.toLowerCase() : path;
  const inside = (path, root) => root && fold(path)?.startsWith(fold(root) + '/');
  const info = async path => { try { return await stat(path); } catch { return undefined; } };
  const plugin = normalize(pluginRoot);
  let repo;
  async function findRepo() {
    let root = normalize(cwd);
    for (let i = 0; root && i < 24; i++, root = parent(root)) {
      const dotGit = await info(root + '/.git');
      if (dotGit?.kind === 'dir' || dotGit?.kind === 'file') return root;
    }
  }
  return async (operand, directory) => {
    if (!directory && !absolute.test(operand) && !macRoot.test(operand)) return undefined;
    let path = literalPath(operand, directory, platform);
    if (path?.startsWith('/~/')) {
      try {
        const home = normalize(await getHome?.());
        path = home && home + path.slice(2);
      } catch { return undefined; }
    }
    if (!path) return undefined;
    const file = await info(path);
    if (file?.kind !== 'file' || !Number.isFinite(file.size) || file.size < 0 || file.size > maxScriptBytes) return undefined;
    const root = inside(path, plugin) ? plugin : await (repo ??= findRepo());
    if (!inside(path, root)) return undefined;
    const realRoot = normalize((await info(root))?.realPath) ?? root;
    const realPath = normalize(file.realPath);
    if (!inside(realPath, realRoot)) return undefined;
    try {
      const source = await read(realPath);
      if (typeof source === 'string' && source.length <= maxScriptBytes) return source;
    } catch {}
  };
}

function literalPipe(words) {
  const [program, ...args] = words;
  if (base(program) === 'echo' && args.length === 1 && !args[0].startsWith('-')) return args[0];
  if (base(program) === 'printf' && args.length === 2 && ['%s', '%s\\n'].includes(args[0])) return args[1];
}

const stdinRedirect = redirects => redirects.findLast(({ redirect, fd }) => redirect.startsWith('<') && (!fd || fd === '0'));
const matchedHeredoc = input => input?.matched && /^<<-?$/.test(input.redirect) ? input.body : undefined;
async function interpreterCandidatesTarget(candidates, args, redirects, { cwd, platform, pipe, pipeHeredoc, stagedScripts, readScript, inertScript }) {
  const { sources, paths, firstTail } = candidates;
  const launcherArgument = interpreterArgumentsTarget(args, firstTail);
  if (launcherArgument) return launcherArgument;
  for (const source of sources) {
    const label = interpreterSourceTarget(source, cwd, platform, { inline: true, inert: source === inertScript, name: candidates.name });
    if (label) return label;
  }
  const piped = interpreterSourceTarget(pipe, cwd, platform, { heredoc: pipeHeredoc });
  if (piped) return piped;
  for (const input of redirects) {
    const { redirect, fd, target, body } = input;
    if (fd && fd !== '0') continue;
    if (redirect === '<' && target) paths.add(target);
    const label = interpreterSourceTarget(redirect === '<<<' ? target : body, cwd, platform, {
      heredoc: matchedHeredoc(input) !== undefined, name: candidates.name,
    });
    if (label) return label;
  }
  for (const path of paths) {
    const file = await readScript?.(path, cwd);
    const label = interpreterSourceTarget(file, cwd, platform, { file: true });
    if (label) return label;
    const staged = stagedScripts.get(literalPath(path, cwd, platform));
    const stagedLabel = interpreterSourceTarget(staged, cwd, platform, { startup: false, heredoc: true });
    if (stagedLabel) return stagedLabel;
  }
}

function catHeredoc(name, args, redirects) {
  if (name !== 'cat' || args.length && (args.length !== 1 || args[0] !== '-')) return undefined;
  return matchedHeredoc(stdinRedirect(redirects));
}

function literalOutput(name, args, commandArgs) {
  if (name === 'echo') {
    const noNewline = args[0] === '-n';
    const operands = noNewline ? args.slice(1) : args;
    if (operands.length && !operands[0].startsWith('-')) return operands.join(' ') + (noNewline ? '' : '\n');
  }
  const text = literalPipe(commandArgs);
  if (text !== undefined) return text + (args[0] === '%s\\n' ? '\n' : '');
}

// Only a literal one-command wrapper, with positional arguments. No shell
// expansion or evaluation is needed to check the invocation.
function launcherFunction(segments, i) {
  const header = segments[i];
  if (header.after !== '(' || header.words.length !== 1 || segments[i + 1]?.after !== ')' ||
      segments[i + 2]?.after !== '{' || segments[i + 4]?.after !== '}') return;
  const body = segments[i + 3].words;
  if (launcher.test(base(body[0]))) return body;
}

async function shellTarget(command, cwd, platform, {
  depth = 0, posix, powershell, parsed, readScript, getHome, inheritedLaunchers, prefixPass = false, rawCwd = cwd, physicalCwd = rawCwd, resolver,
  homeState, cdpathEntries, pwdState, previousRawCwd, previousPhysicalCwd, altCwds = [], tainted = false,
} = {}) {
  if (depth > 12) return undefined;
  const lexed = parsed ?? lexShell(command, { platform: posix ? 'darwin' : 'win32', extendedRedirects: true, depth });
  const initialCwd = cwd, initialRawCwd = rawCwd, initialPhysicalCwd = physicalCwd;
  const initialState = { homeState, cdpathEntries, pwdState, previousRawCwd, previousPhysicalCwd, altCwds, tainted };
  // zsh's cdpath is an array assignment the scan does not read: a bare-name cd then lands somewhere unknown.
  if (/(?:^|[\s;&|(])cdpath=\(/.test(command)) cdpathEntries ??= 'unknown';
  // Real-path resolution of destinations needs a POSIX shell and a host that can stat.
  const resolving = resolver && posix && platform !== 'win32' ? resolver : undefined;
  const destinations = [], links = new Map(), settingsFolders = new Set(), diskSources = new Set();
  // Notes a destination for real-path resolution after the scan. `spelled` is the word with spelled substitutions evaluated.
  const pwdView = () => ({ cwd: rawCwd, pwd: pwdState, previous: previousRawCwd });
  // A word as the command spells it: the HOME it assigned, PWD, OLDPWD, and the variables it set.
  const spellPath = (word, variables = pathVariables) => substituteVariables(withPwd(expandHome(literalVariable(word, pathVariables), homeState), pwdView()), variables);
  const spell = raw => { const value = spellPath(raw); return isSpelled(value) ? value : undefined; };
  // HOME, PWD and CDPATH change what ~, $PWD and a bare cd mean. A computed value leaves the meaning unknown.
  // An assignment that follows && or ||, runs in a subshell, a pipeline or the background, may or may not reach the rest of the
  // line: its variable is then unknown, which the guard treats as the folder that could be the settings folder.
  const applyAssignment = (variable, value, uncertain = false) => {
    if (uncertain) {
      if (variable === 'HOME') homeState = '$substitution';
      else if (variable === 'PWD') pwdState = '$substitution';
      else if (variable === 'OLDPWD') previousRawCwd = previousPhysicalCwd = undefined;
      else if (/^cdpath$/i.test(variable)) cdpathEntries = 'unknown';
      return;
    }
    if (variable === 'HOME') homeState = spell(value) ?? '$substitution';
    else if (variable === 'PWD') pwdState = spell(value) ?? '$substitution';
    else if (variable === 'OLDPWD') previousRawCwd = previousPhysicalCwd = spell(value);
    else if (/^cdpath$/i.test(variable) && !cdpathArray) {
      const entries = value === '' ? [] : value.split(':').map(entry => entry === '' ? '.' : spell(entry));
      cdpathEntries = entries.includes(undefined) ? 'unknown' : entries;
    }
  };
  const note = (raw, spelled, extra = {}) => {
    if (!resolving) return;
    let value = literalVariable(spelled ?? raw, pathVariables);
    if (typeof value !== 'string' || !value) return;
    const variables = positional.length ? new Map([...pathVariables, ...positional.map((word, index) => [String(index + 1), word])]) : pathVariables;
    value = throughLinks(substituteVariables(withPwd(expandHome(value, homeState), pwdView()), variables), rawCwd, links);
    // $home and $claude_config_dir are not HOME and CLAUDE_CONFIG_DIR, but a model can spell them to dodge the check: while one is still unknown
    // it stands for the unknown settings folder, as a computed HOME does.
    value = value.replace(/^\$(?:\{(?:home|claude_config_dir)\}|(?:home|claude_config_dir)(?!\w))(?=\/)/, '$substitution/Library/Application Support/sleight');
    if (!extra.entry && isSpelled(value) && distinctName(foldName(entryName(value)))) settingsFolders.add(rawPath(value.replace(/\/[^/]*$/, '') || '.', rawCwd));
    const variants = expandBraces(value);
    for (const cwdOf of new Set([rawCwd, physicalCwd, ...altCwds])) {
      if (!variants) destinations.push({ value, cwd: cwdOf, tainted: tainted && cwdOf === undefined, ...extra, tooMany: true });
      else for (const variant of variants)
        if (!deviceFile.test(variant)) destinations.push({ value: variant, cwd: cwdOf, tainted: tainted && cwdOf === undefined, ...extra });
    }
  };
  let changedDirectory = false, pipe, decodedPipe = false, pipeHeredoc = false, launcherCommand = false, programHeredoc = false;
  const startupPaths = [], startupTexts = [];
  const launcherVariables = new Map(inheritedLaunchers), pathVariables = new Map(), launcherWrappers = new Map(), literalOnly = new Map();
  let positional = [];
  const stagedScripts = new Map();
  let hasNewPrefixes = false, unreadablePrefix = false;
  const segments = shellSegments(lexed.tokens);
  const evaluated = resolving && lexed.substitutions.length ? evaluatedSegments(command, depth, rawCwd, segments) : undefined;
  // Only a top-level POSIX command: a nested shell's or substitution's output may run as code.
  const inertScripts = depth === 0 && posix && platform !== 'win32' ? inertPythonSegments(lexed, segments) : new Map();
  let parenDepth = 0;
  // zsh's cdpath=(a "b c") is an array assignment: read its words, or leave it unknown when one cannot be.
  const cdpathArray = /(?:^|[\s;&|(])cdpath=\(([^()]*)\)/.exec(command);
  if (cdpathArray) {
    const entries = [...cdpathArray[1].matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(match => spell(match[1] ?? match[2] ?? match[3]));
    cdpathEntries = entries.includes(undefined) || /(?:^|[\s;&|(])CDPATH=/.test(command) ? 'unknown' : entries;
  }
  for (const [i, segment] of segments.entries()) {
    const { words, redirects, after } = segment;
    const inertScript = inertScripts.get(segment);
    const evaluatedSegment = evaluated?.[i];
    const uncertain = parenDepth > 0 || ['&&', '||', '|', '|&', '&'].includes(segments[i - 1]?.after) || ['|', '|&', '&'].includes(after) ||
      words.some(word => keyword.test(word) && word !== '!');
    for (const [index, { redirect, target }] of redirects.entries()) {
      if (!outputRedirect.test(redirect) || redirect.includes('&') && descriptor.test(target ?? '')) continue;
      if (globalPreferences.test(foldName(literalPath(literalVariable(target, pathVariables), cwd, platform)))) return PROTECTED.launcher;
      const label = literalTarget(target, cwd, platform) ?? literalTarget(literalVariable(target, pathVariables), cwd, platform) ??
        (literalOnly.size ? literalTarget(literalVariable(target, literalOnly), cwd, platform) : undefined);
      if (label) return label;
      note(target, evaluatedSegment?.redirects[index]?.target, { preferences: true });
    }
    // env -C DIR runs its command in DIR. The redirects above belong to this shell, so only what follows sees the change.
    const outerCwd = cwd, outerRawCwd = rawCwd, outerPhysicalCwd = physicalCwd;
    const envChdir = chdirOf(words);
    if (envChdir !== undefined) {
      cwd = literalPath(literalVariable(envChdir, pathVariables), cwd, platform);
      rawCwd = movedDirectory(substituteVariables(literalVariable(envChdir, pathVariables), pathVariables), rawCwd, true);
      physicalCwd = rawCwd;
    }
    const legacyArgs = commandWords(words);
    const prefixed = prefixedCommandWords(words);
    hasNewPrefixes ||= prefixed != null && prefixed.length !== legacyArgs.length;
    unreadablePrefix ||= prefixed === null && words.some(unreadablePrefixIntent);
    const commandArgs = prefixPass ? prefixed ?? legacyArgs : legacyArgs;
    const [program, ...args] = commandArgs;
    const name = base(program);
    // HOME=x CMD and CDPATH=x cd: the assignment is seen by the command that runs (a shell, cd), not by the rest of the line.
    const scoped = [];
    let afterEnv = false;
    const prefixWords = program === undefined ? [] : words;
    for (let k = 0; k < prefixWords.length; k++) {
      const word = prefixWords[k];
      const match = /^([a-z_]\w*)=(.*)$/is.exec(word);
      if (match) scoped.push([match[1], match[2]]);
      else if (keyword.test(word)) continue;
      else if (!afterEnv && base(word) === 'env') afterEnv = true;
      // env's own options, and the word after the ones that take an argument
      else if (afterEnv && word.startsWith('-') && word !== '-') { if (/^(?:-[a-zA-Z]*[uC]|--(?:unset|chdir))$/.test(word)) k++; }
      else break;
    }
    const enterScope = () => {
      const saved = { homeState, cdpathEntries, pwdState };
      for (const [variable, value] of scoped) applyAssignment(variable, literalVariable(value, pathVariables));
      return () => { ({ homeState, cdpathEntries, pwdState } = saved); };
    };
    const fn = launcherFunction(segments, i);
    if (fn) launcherWrappers.set(program, fn);
    if (name === 'set' && args[0] === '--') positional = args.slice(1);
    if (name === 'for' && args[1] === 'in') {
      const value = args.slice(2).find(arg => launcher.test(base(literalVariable(arg, launcherVariables))));
      if (value) launcherVariables.set(args[0], literalVariable(value, launcherVariables));
      else launcherVariables.delete(args[0]);
    }
    const wrapper = launcherWrappers.get(program);
    const invocation = wrapper ? wrapper.flatMap(word => word === '$@' ? args :
      /^\$[1-9]$/.test(word) ? [args[Number(word[1]) - 1]] : [word]) :
      program === '$@' ? positional : commandArgs;
    const [executable, ...launchArgs] = invocation;
    if (words.includes('xargs')) {
      const input = stdinRedirect(redirects);
      if (input?.redirect === '<<<' && input.target) launchArgs.push(...input.target.trim().split(/\s+/));
    }
    const launch = launcherTarget(executable, launchArgs, launcherVariables);
    if (launch) return launch;
    const settingsLaunch = settingsLauncherTarget(executable, launchArgs, redirects, launcherVariables);
    if (settingsLaunch) return settingsLaunch;
    if (['alias', 'export', 'declare', 'typeset', 'readonly'].includes(name) || !program && words.every(word => assignment.test(word) || keyword.test(word))) {
      const assigned = program ? args : words;
      const evaluatedWords = evaluatedSegment && (program ? commandWords(evaluatedSegment.words).slice(1) : evaluatedSegment.words);
      for (const [position, word] of assigned.entries()) {
        const assignment = /^([a-z_]\w*)=(.*)$/is.exec(word);
        if (!assignment) continue;
        const [, variable, raw] = assignment;
        const value = literalVariable(raw, pathVariables);
        const spelled = evaluatedWords?.length === assigned.length ? /^[a-z_]\w*=(.*)$/is.exec(evaluatedWords[position])?.[1] : undefined;
        const pathValue = spelled === undefined ? value : literalVariable(spelled, pathVariables);
        if (name === 'alias') {
          if (launcher.test(base(value))) launcherWrappers.set(variable, [value, '$@']);
          else launcherWrappers.delete(variable);
          continue;
        }
        applyAssignment(variable, pathValue, uncertain);
        if (literalPath(pathValue, cwd, platform) && variable !== 'HOME') pathVariables.set(variable, pathValue);
        else pathVariables.delete(variable);
        // The literal checks read what the command assigned to HOME (the map below is read by nothing else, so it is not expanded twice).
        if (variable === 'HOME') { if (literalPath(pathValue, cwd, platform)) literalOnly.set('HOME', pathValue); else literalOnly.delete('HOME'); }
        // CLAUDE_CONFIG_DIR gets the HOME treatment: a computed value stands for the settings folder, an empty one for /.
        if (variable === 'CLAUDE_CONFIG_DIR')
          pathVariables.set(variable, (!uncertain && (pathValue === '' ? '/' : spell(pathValue))) || '$substitution/Library/Application Support/sleight');
        if (launcher.test(base(value))) launcherVariables.set(variable, value);
        else launcherVariables.delete(variable);
      }
    }
    launcherCommand ||= launcher.test(name);
    const execOption = args.indexOf('--exec');
    if (execOption >= 0 && launcher.test(base(args[execOption + 1]))) {
      const label = launcherTarget(args[execOption + 1], args.slice(execOption + 2));
      if (label) return label;
    }

    const isShell = shell.test(name);
    const isInterpreter = interpreter.test(name);
    const inline = isShell ? inlineScript(name, args) : undefined;
    const candidates = isInterpreter ? interpreterCandidates(name, args) : undefined;
    let script = name === 'eval' ? args.join(' ') : inline?.source, fromFile = false, stagedSource, heredocInput = false;
    // Keep the conservative 1.x check for a split Application Support
    // destination inside shell source. Never apply it to quoted prose.
    if ((isShell || name === 'eval') && script) {
      // Check ANSI-C quoted writer source without changing the variable
      // references passed to the recursive shell scan.
      if (/^\$(?:tee|touch|rm|chmod|truncate)\s/.test(script)) {
        const label = await shellTarget(script.slice(1), cwd, platform, { depth: depth + 1, posix, powershell, readScript });
        if (label) return label;
      }
      const source = name === 'eval' ? script : args.slice(inline.index).join(' ');
      if (/^\s*(?:(?:bash|sh|zsh)\s+-c\s+["']?)?(?:tee|touch|rm|chmod|truncate)\s/.test(source) &&
          /\/Library\/Application Support\/sleight\//i.test(source)) return PROTECTED.settings;
    }
    const input = stdinRedirect(redirects);
    if (candidates) {
      const label = await interpreterCandidatesTarget(candidates, args, redirects, {
        cwd, platform, pipe, pipeHeredoc, stagedScripts, readScript, inertScript,
      });
      if (label) return label;
      programHeredoc ||= typeof input?.body === 'string';
    } else if (script === undefined && (isShell || isInterpreter)) {
      const operand = scriptOperand(name, args);
      if (operand === undefined || operand === '-' || operand === '/dev/stdin') {
        if (!input && isShell && decodedPipe) return PROTECTED.launcher;
        if (!input) { script = pipe; heredocInput = pipeHeredoc; }
        else if (input.redirect === '<<<') script = input.target;
        else if (input.redirect === '<' && input.target) {
          script = await readScript?.(input.target, cwd); fromFile = true;
          stagedSource = stagedScripts.get(literalPath(input.target, cwd, platform));
        }
        else {
          script = input.body;
          programHeredoc ||= typeof script === 'string';
          heredocInput = matchedHeredoc(input) !== undefined;
        }
      } else if (operand && !launcher.test(base(operand))) {
        if (isInterpreter) {
          const label = interpreterArgumentsTarget(args, args.indexOf(operand));
          if (label) return label;
        }
        stagedSource = stagedScripts.get(literalPath(operand, cwd, platform));
        script = await readScript?.(operand, cwd); fromFile = true;
      }
    }
    const sourced = name === 'source' || name === '.';
    const direct = /^(?:\.{1,2}[\\/]|\/|[a-z]:[\\/])/i.test(program ?? '');
    if (stagedSource === undefined && (sourced || direct)) {
      const operand = sourced ? args[args[0] === '--' ? 1 : 0] : program;
      stagedSource = stagedScripts.get(literalPath(operand, cwd, platform));
    }
    const stdoutRedirect = redirects.findLast(({ redirect, fd }) => outputRedirect.test(redirect) && (!fd || fd === '1'));
    const heredoc = catHeredoc(name, args, redirects);
    const teeSource = name === 'tee' ? input ? matchedHeredoc(input) : pipe : undefined;
    const writtenSource = heredoc ?? teeSource ?? literalOutput(name, args, commandArgs);
    const toPipe = (after === '|' || after === '|&') && !stdoutRedirect;
    decodedPipe = toPipe && name === 'base64' && args.some(arg => /^(?:--decode|-[^-]*[dD])$/.test(arg));
    pipeHeredoc = toPipe && (heredoc !== undefined || teeSource !== undefined && (!input ? pipeHeredoc : true));
    pipe = toPipe ? literalPipe(commandArgs) ?? writtenSource : undefined;
    // Inspect staged source alongside the existing file read. The existing
    // file can still matter when an earlier command appends or fails.
    for (const [source, file, startupSource] of [[script, fromFile, !fromFile], [stagedSource, false, false]]) {
      if (!source) continue;
      if (name === 'eval' || isShell || source === stagedSource && (sourced || !isInterpreter)) {
        const scriptIsPowerShell = name === 'pwsh' || name === 'powershell';
        const leave = enterScope();
        const label = await shellTarget(source, cwd, platform, {
          depth: depth + 1, posix: posix && !scriptIsPowerShell, powershell: powershell || scriptIsPowerShell, readScript, getHome,
          inheritedLaunchers: launcherVariables, rawCwd, physicalCwd, resolver,
          homeState, cdpathEntries, pwdState, previousRawCwd, previousPhysicalCwd, altCwds, tainted,
        });
        leave();
        if (label) return label;
      } else {
        // Inline code only: a source file that names a startup file is not a write to it.
        const inert = source === script && source === inertScript;
        const label = interpreterSourceTarget(source, cwd, platform, { file, startup: startupSource, inert, name: source === script && !file ? name : undefined });
        if (label) return label;
        if (inert) continue;
      }
      if ((source === script && heredocInput || source === stagedSource) && shortHeredocLauncher.test(source.replace(phraseBreaks, ' ')))
        return PROTECTED.launcher;
    }
    const defaults = name === 'defaults' ? defaultsDestination(args, pathVariables, cwd, platform) : undefined;
    if (defaults?.terminalSwitch) return PROTECTED.launcher;
    const utility = name.replace(/^g(?=(?:cp|mv|ln|dd|sed|tee|install|touch|chmod|rm|sort|shuf|uniq|truncate|split|csplit|link|unlink|mkdir|rmdir|mktemp|shred|tar|find|patch|awk)$)/, '');
    // Quote removal leaves the dollar prefix on ANSI-C and translated options.
    const operands = utility === 'sed' ? args.map(arg => arg.replace(/^\$(?:-|\\x2d|\\055)/i, '-')) : args;
    const paths = defaults ? [defaults.path] : [
      ...writeOperands(utility, operands, powershell), ...writerOutputs(utility, args),
    ];
    const evaluatedCommand = evaluatedSegment && (prefixPass ? prefixedCommandWords(evaluatedSegment.words) ?? commandWords(evaluatedSegment.words) : commandWords(evaluatedSegment.words));
    const evaluatedArgs = evaluatedCommand?.slice(1);
    const evaluatedWrites = evaluatedArgs && !defaults ? [
      ...writeOperands(utility, utility === 'sed' ? evaluatedArgs.map(arg => arg.replace(/^\$(?:-|\\x2d|\\055)/i, '-')) : evaluatedArgs, powershell),
      ...writerOutputs(utility, evaluatedArgs),
    ] : undefined;
    const evaluatedPaths = evaluatedWrites?.length === paths.length ? evaluatedWrites : undefined;
    // An output directory can replace the managed command, even when the
    // archive or downloader supplies the final name.
    for (const path of paths) {
      if (/\/\.local\/bin$/i.test(foldName(literalPath(path, cwd, platform)) ?? '') &&
          (/^(?:mv|ln|install|tar|bsdtar|unzip|curl|wget|7z)$/.test(utility) ||
           utility === 'cp' && args.some(arg => /^-[^-]*t|^--target-directory/.test(arg)))) return PROTECTED.shim;
    }
    const recursive = utility === 'find' || utility === 'tar' || utility === 'unzip' ||
      utility === 'rm' && args.some(arg => /^-[a-zA-Z]*[rR]|^--recursive$/.test(arg));
    const terminalEdit = utility === 'plutil' && args.some((arg, i) =>
      (arg === '-replace' || arg === '-insert') && literalVariable(args[i + 1], pathVariables) === terminalKey);
    const treeCopy = utility === 'ditto' || utility === 'rsync' && args.some(arg => arg.startsWith('--delete')) ||
      utility === 'cp' && args.some(arg => /^-[a-zA-Z]*[Rra]|^--recursive$/.test(arg) || launcher.test(base(arg)));
    const symbolic = utility === 'ln' && args.some(arg => /^-[a-zA-Z]*s|^--symbolic$/.test(arg));
    const transfer = !defaults && /^(?:cp|mv|install|ln|rsync|ditto)$/.test(utility) ? transferOperands(utility, args) : undefined;
    const spelledTransfer = transfer && evaluatedArgs ? transferOperands(utility, evaluatedArgs) : transfer;
    const sourceNames = transfer ? transfer.sources.map(entryName).filter(Boolean) : undefined;
    const preferences = terminalEdit || utility !== 'plutil' && utility !== 'defaults';
    for (const [index, path] of paths.entries()) {
      // What a link points at can be a folder above a protected one: linking to ~/Library already exposes the settings.
      const linkSource = utility === 'ln' && index < paths.length - 1;
      const ancestor = recursive || treeCopy || linkSource || utility === 'rm' || utility === 'remove-item' ||
        (utility === 'mv' || utility === 'move-item') && index < paths.length - 1;
      const treeParent = recursive || treeCopy || linkSource || utility === 'mv' && index < paths.length - 1 || utility === 'rm' && glob.test(literalVariable(path, pathVariables));
      const resolved = literalVariable(path, pathVariables);
      if (globalPreferences.test(foldName(literalPath(resolved, cwd, platform))) && preferences) return PROTECTED.launcher;
      if (treeParent) {
        const parent = await protectedParent(resolved, cwd, platform, getHome);
        if (parent) return parent;
      }
      const options = { ancestor, defaultsDomain: defaults?.defaultsDomain };
      const label = literalTarget(path, cwd, platform, options) ??
        ((resolved !== path && literalTarget(resolved, cwd, platform, options)) || undefined) ??
        (literalOnly.size ? literalTarget(literalVariable(path, literalOnly), cwd, platform, options) : undefined);
      if (label) return label;
      const spelled = evaluatedPaths?.[index];
      // sed -i keeps its program text among the operands (the literal check reads it); only the files are destinations.
      const sedProgramText = utility === 'sed' && index === 0 && !args.some(arg => /^(?:-[^-]*[ef]|--(?:expression|file)(?:=|$))/.test(arg));
      const entry = utility === 'rm' || utility === 'unlink' || utility === 'remove-item' || utility === 'mv' && index < paths.length - 1;
      if (defaults?.defaultsDomain) {
        // A domain given as a path is a file the settings folder or the engine's preferences can be reached through.
        if (/\//.test(resolved)) note(path, spelled, { defaultsDomain: true, preferences: defaults.terminal });
        continue;
      }
      if (!sedProgramText) note(path, spelled, { ancestor, treeParent, entry, preferences, linkName: symbolic && index === paths.length - 1,
        ...(transfer && path === transfer.destination ? { sources: sourceNames } : {}) });
      if (symbolic && linkSource && paths.length >= 2 && !absolute.test(resolved) && !rootPrefix.test(resolved) && /\//.test(paths.at(-1))) {
        // A symbolic link's relative target is read from the link's folder.
        const joined = paths.at(-1).replace(/[^/]*\/*$/, '') + resolved;
        const label = literalTarget(joined, cwd, platform, options);
        if (label) return label;
        const parent = await protectedParent(joined, cwd, platform, getHome);
        if (parent) return parent;
        note(joined, undefined, { ancestor, treeParent });
      }
    }
    if (symbolic && paths.length === 2 && !transfer?.targeted) {
      // A link made here can be written through later in the same command, before it exists on disk.
      const link = rawPath(spellPath(evaluatedPaths?.[1] ?? paths[1]), rawCwd);
      const target = evaluatedPaths?.[0] ?? paths[0];
      if (link) {
        const spelledTarget = spellPath(target);
        links.set(link, isSpelled(spelledTarget) ? (absolute.test(spelledTarget) || rootPrefix.test(spelledTarget) ? spelledTarget : link.replace(/[^/]*$/, '') + spelledTarget) : undefined);
      }
    }
    if (resolving && transfer?.destination !== undefined) {
      const operands = spelledTransfer?.sources.length === transfer.sources.length ? spelledTransfer : transfer;
      const destination = rawPath(spellPath(operands.destination), rawCwd);
      const destinationWord = spellPath(operands.destination);
      if (!symbolic && typeof destinationWord === 'string' && !isSpelled(destinationWord) && destinationWord.replace(unknownText, '').split('/').at(-1) === '') {
        for (const source of operands.sources) {
          const from = rawPath(spellPath(source), rawCwd);
          if (from && settingsFolders.has(from)) return PROTECTED.settings;
          if (from) diskSources.add(from);
        }
      }
      if (symbolic && destination && (operands.sources.length > 1 || operands.targeted)) {
        // ln -s A B folder makes folder/A and folder/B.
        for (const source of operands.sources) {
          const spelledSource = spellPath(source);
          links.set(destination + '/' + entryName(source), isSpelled(spelledSource)
            ? (absolute.test(spelledSource) || rootPrefix.test(spelledSource) ? spelledSource : destination + '/' + spelledSource) : undefined);
        }
        // A computed source names its link by a name the guard cannot read: anything in the folder may be that link.
        if (operands.sources.some(source => !isSpelled(spellPath(source)))) links.set(destination, undefined);
      } else if (!symbolic && destination && operands.sources.length === 1 && !operands.destination.endsWith('/') &&
          (utility === 'mv' || utility === 'ditto' || utility === 'cp' && args.some(arg => /^-[a-zA-Z]*[RrPa]/.test(arg)) ||
           utility === 'rsync' && args.some(arg => /^-[a-zA-Z]*[al]|^--(?:archive|links)/.test(arg)))) {
        // A moved or copied tree, or link, is reached through its new name until the command ends.
        const spelledSource = spellPath(operands.sources[0]);
        const moved = isSpelled(spelledSource) ? rawPath(spelledSource, rawCwd) : undefined;
        links.set(destination, moved);
        // or, when the destination is a folder already, inside it under the source's own name
        links.set(destination + '/' + entryName(operands.sources[0]), moved);
      }
    }
    if (name === 'launchctl' && args[0] === 'setenv' && /^SLEIGHT_/i.test(args[1] ?? '')) return switchLabel(args[1].slice(8));
    const outputs = redirects.filter(({ redirect, target }) => outputRedirect.test(redirect)
      && !(redirect.includes('&') && descriptor.test(target ?? ''))).map(({ target }) => target);
    const stagedWrites = new Map();
    if (writtenSource !== undefined && /^(?:>|>>|>\|)$/.test(stdoutRedirect?.redirect ?? '')) {
      const path = literalPath(stdoutRedirect.target, cwd, platform);
      if (path) stagedWrites.set(path, (stdoutRedirect.redirect === '>>' ? stagedScripts.get(path) ?? '' : '') + writtenSource);
    }
    if (teeSource !== undefined) for (const output of paths) {
      const path = literalPath(output, cwd, platform);
      if (path) stagedWrites.set(path, (args.some(arg => arg === '-a' || arg === '--append') ? stagedScripts.get(path) ?? '' : '') + teeSource);
    }
    for (const output of outputs) stagedScripts.delete(literalPath(output, cwd, platform));
    if (name !== 'chmod' && name !== 'touch') {
      for (const path of paths) stagedScripts.delete(literalPath(path, cwd, platform));
    }
    for (const [path, source] of stagedWrites) stagedScripts.set(path, source);
    startupPaths.push(...[...outputs, ...paths].map(path => literalPath(literalVariable(path, pathVariables), cwd, platform) ?? path));
    startupTexts.push(commandArgs.join(' '), ...redirects.filter(({ redirect }) => redirect.startsWith('<<')).map(({ body, target }) => body ?? target));
    if (envChdir !== undefined) { cwd = outerCwd; rawCwd = outerRawCwd; physicalCwd = outerPhysicalCwd; }
    if (after === '(') parenDepth++;
    else if (after === ')') parenDepth = Math.max(0, parenDepth - 1);
    if (name === 'popd') { rawCwd = physicalCwd = previousRawCwd = previousPhysicalCwd = undefined; altCwds = []; }
    if (name === 'cd' || name === 'pushd') {
      const leave = enterScope();
      const directory = name === 'cd' && !args.length ? '~' : args.includes('-') ? '-' : args.find(arg => !arg.startsWith('-'));
      cwd = directory === '-' ? undefined : literalPath(literalVariable(directory, pathVariables), cwd, platform);
      const spelledDirectory = evaluatedArgs && name === 'cd' && !args.length ? directory : evaluatedArgs?.find(arg => !arg.startsWith('-')) ?? directory;
      // cd follows the spelled path and its `..` unless -P is in the flags; the shell can also be set to follow links
      // (set -P), so the directory is tracked both ways and a destination is checked from each.
      const target = withPwd(expandHome(substituteVariables(literalVariable(spelledDirectory, pathVariables), pathVariables), homeState), pwdView());
      const chased = args.some(arg => /^-[a-zA-Z]*P/.test(arg));
      const before = { raw: rawCwd, physical: physicalCwd };
      let cdpathUnknown = false;
      if (target === '-') {
        rawCwd = previousRawCwd; physicalCwd = previousPhysicalCwd; altCwds = [];
      } else if (typeof target === 'string' && cdpathEntries !== undefined && !/^(?:\/|\.\.?(?:\/|$)|~)/.test(target) && cdpathEntries === 'unknown') {
        // A bare name is looked up along a CDPATH the guard cannot read.
        rawCwd = physicalCwd = undefined; altCwds = []; cdpathUnknown = true;
      } else {
        // A bare name is also looked up in each CDPATH entry, before the working directory.
        const viaPath = typeof target === 'string' && cdpathEntries !== undefined && !/^(?:\/|\.\.?(?:\/|$)|~)/.test(target)
          ? cdpathEntries.filter(entry => entry !== '.').flatMap(entry => [rawCwd, physicalCwd].map(from => movedDirectory(target, movedDirectory(entry, from, true), chased))) : [];
        altCwds = [...altCwds.map(from => movedDirectory(target, from, chased)), ...viaPath].filter(value => value !== undefined).slice(0, 16);
        physicalCwd = movedDirectory(target, physicalCwd, true);
        rawCwd = movedDirectory(target, rawCwd, chased);
      }
      previousRawCwd = before.raw; previousPhysicalCwd = before.physical; pwdState = undefined;
      if (uncertain) altCwds = [...altCwds, before.raw, before.physical].filter(value => value !== undefined).slice(0, 16);
      tainted = rawCwd === undefined && (tainted || cdpathUnknown || typeof target === 'string' && target.startsWith('$substitution/Library/Application Support/sleight'));
      // cd -P records where the links lead, so a later `cd ..` leaves from there. A link made earlier in the command leads where it was told.
      if (rawCwd !== undefined && chased && resolving) physicalCwd = rawCwd = await resolving.real(throughLinks(rawCwd, undefined, links));
      changedDirectory = true;
      leave();
      // cd sets PWD and OLDPWD again, so what the command assigned to them earlier no longer holds.
      pwdState = undefined;
      // The literal checks keep reading what was assigned: the cd may not run, or may fail, and 1.6.5 read the assignment.
      for (const name of ['PWD', 'OLDPWD']) if (pathVariables.has(name)) literalOnly.set(name, pathVariables.get(name));
      pathVariables.delete('PWD'); pathVariables.delete('OLDPWD');
    }
  }
  const startup = startupWrite(startupPaths, startupTexts, undefined, platform);
  if (startup) return startup;
  // routine-launcher.mjs is left out: the repo ships plugins/sleight/lib/routine-launcher.mjs.
  if (resolving) for (const from of diskSources) for (const name of distinctNames)
    if (name !== 'routine-launcher.mjs' && await resolving.exists(from + '/' + name)) return PROTECTED.settings;
  if (destinations.length) {
    const labels = await Promise.all(destinations.map(destination => destinationLabel(destination, { resolver: resolving, platform, getHome })));
    const label = labels.find(Boolean);
    if (label) return label;
  }
  for (const { body, parsed } of lexed.substitutions) {
    const label = await shellTarget(body, changedDirectory ? undefined : initialCwd, platform, {
      depth: depth + 1, posix, powershell, parsed, readScript, getHome, inheritedLaunchers: launcherVariables,
      rawCwd: changedDirectory ? undefined : initialRawCwd, physicalCwd: changedDirectory ? undefined : initialPhysicalCwd, resolver,
      homeState, cdpathEntries, pwdState, previousRawCwd, previousPhysicalCwd, altCwds: changedDirectory ? [] : initialState.altCwds, tainted,
    });
    if (label) return label;
  }
  if (launcherCommand && programHeredoc) return PROTECTED.launcher;
  if (unreadablePrefix) return PROTECTED.launcher;
  // A normalized command can add a refusal. The original lexer, argv and
  // directory flow retain the first decision, including their refusal labels.
  if (!prefixPass && hasNewPrefixes) {
    return shellTarget(command, initialCwd, platform, { depth, posix, powershell, parsed: lexed, readScript, getHome, inheritedLaunchers, prefixPass: true, rawCwd: initialRawCwd, physicalCwd: initialPhysicalCwd, resolver, ...initialState });
  }
}

export async function preapprovedWriteTarget(input, options) {
  // Run the preserved decision first. The extended shell scan can only add refusals.
  const baseline = await baseWriteTarget(input, options);
  return baseline ?? additionalWriteTarget(input, options);
}

// Resolves a shell destination the way a file tool's is. Without a host stat nothing resolves and nothing refuses.
function shellResolver({ platform, stat, getHome, home, getConfigDir, after, knowsHome }) {
  if (typeof stat !== 'function' || platform === 'win32') return undefined;
  const cache = new Map(), answers = new Map(), dangling = new Set();
  let timedOut = false;
  // One lookup per path for the whole call: N files in one folder cost the folder's depth plus N, not N times the depth.
  const cachedStat = path => {
    // The recorded host rejects with ENOENT for a path that is not there. An answer without a real path (nothing, or a dangling
    // link) leaves the path unplaced. A dangling link is remembered, since a write through it can reach any file.
    if (!answers.has(path)) answers.set(path, Promise.resolve().then(() => stat(path)).then(info => {
      if (info?.isLink && typeof info.realPath !== 'string') dangling.add(path);
      return info;
    }));
    return answers.get(path);
  };
  return {
    knowsHome, dangling, get timedOut() { return timedOut; },
    exists: path => cachedStat(path).then(info => info?.kind === 'file', () => false),
    real(path, cwd) {
      const key = cwd + '\0' + path;
      if (!cache.has(key)) cache.set(key, Promise.resolve()
        .then(() => resolvedMutationPath(path, { cwd, platform, stat: cachedStat, getHome, home, getConfigDir, after, onTimeout: () => { timedOut = true; } }, Date.now() + 2500))
        .catch(() => undefined));
      return cache.get(key);
    },
  };
}

async function additionalWriteTarget(input, { cwd, platform = runtimePlatform, ...host } = {}) {
  if (['Bash', 'PowerShell', 'Monitor'].includes(input.tool) && typeof input.command === 'string') {
    const readScript = scriptReader({ cwd, platform, ...host });
    let home = host.home;
    const getHome = () => home ??= host.getHome?.();
    // Git Bash accepts both POSIX escaping and Windows path spellings.
    if (input.tool !== 'PowerShell' && platform === 'win32') {
      const label = await shellTarget(input.command, literalPath(cwd, undefined, platform), platform, { readScript, getHome });
      if (label) return label;
    }
    const dialect = input.tool === 'PowerShell' && !platform ? 'win32' : platform;
    const resolver = shellResolver({ cwd, platform: dialect, getHome, ...host, knowsHome: host.home !== undefined || typeof host.getHome === 'function' });
    return shellTarget(input.command, literalPath(cwd, undefined, dialect), dialect, {
      posix: input.tool !== 'PowerShell', powershell: input.tool === 'PowerShell', readScript, getHome,
      rawCwd: typeof cwd === 'string' && absolute.test(cwd) ? cwd : undefined, resolver,
    });
  }
}

export const preapprovedWriteDenied = async (input, options) => !!await preapprovedWriteTarget(input, options);
