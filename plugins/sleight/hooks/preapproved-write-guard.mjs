import { GATED_COMMANDS, isPersonSettingsCommand } from '../lib/settings-command-policy.mjs';
import { writerOutputs } from './writer-outputs.mjs';
import { lexShell, shellSegments } from './shell-words.mjs';
import { inertPythonSegments } from './inert-python.mjs';
import { preapprovedWriteTarget as baseWriteTarget, PROTECTED, sourceData, inspectionSource, settingsText } from './preapproved-write-guard-base.mjs';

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
    || startupFile.test(literalPath(path, cwd, platform)?.toLowerCase() ?? ''))) return undefined;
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
function matchesName(pattern, name) {
  let i = 0, j = 0, star = -1, retry = 0;
  while (j < name.length) {
    if (pattern[i] === '?' || pattern[i] === name[j]) { i++; j++; }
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
  let root = literalPath(path, cwd, platform, true)?.toLowerCase();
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
    const home = literalPath(await getHome(), undefined, platform)?.toLowerCase();
    if (home === root || home?.startsWith(root + '/')) return PROTECTED.aboveSleight;
  }
}

function literalTarget(path, cwd, platform, { ancestor, defaultsDomain } = {}) {
  const value = literalPath(path, cwd, platform, true)?.normalize('NFC').toLowerCase();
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

const base = word => (word ?? '').split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/, '');
const shell = /^(?:sh|bash|dash|zsh|ksh|fish|pwsh|powershell)$/;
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
        globalPreferences.test(literalPath(domain, cwd, platform))) return { terminalSwitch: true };
  }
  if (verb === 'export') return { path: args[i + 1] };
  if (['write', 'import', 'rename', 'delete', 'delete-all'].includes(verb))
    return { path: args[i], defaultsDomain: true };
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
    const parent = parentLabel(literalPath(match[2], cwd, platform)?.toLowerCase() ?? '');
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
  depth = 0, posix, powershell, parsed, readScript, getHome, inheritedLaunchers, prefixPass = false,
} = {}) {
  if (depth > 12) return undefined;
  const lexed = parsed ?? lexShell(command, { platform: posix ? 'darwin' : 'win32', extendedRedirects: true, depth });
  const initialCwd = cwd;
  let changedDirectory = false, pipe, decodedPipe = false, pipeHeredoc = false, launcherCommand = false, programHeredoc = false;
  const startupPaths = [], startupTexts = [];
  const launcherVariables = new Map(inheritedLaunchers), pathVariables = new Map(), launcherWrappers = new Map();
  let positional = [];
  const stagedScripts = new Map();
  let hasNewPrefixes = false, unreadablePrefix = false;
  const segments = shellSegments(lexed.tokens);
  // Only a top-level POSIX command: a nested shell's or substitution's output may run as code.
  const inertScripts = depth === 0 && posix && platform !== 'win32' ? inertPythonSegments(lexed, segments) : new Map();
  for (const [i, segment] of segments.entries()) {
    const { words, redirects, after } = segment;
    const inertScript = inertScripts.get(segment);
    for (const { redirect, target } of redirects) {
      if (!outputRedirect.test(redirect) || redirect.includes('&') && descriptor.test(target ?? '')) continue;
      if (globalPreferences.test(literalPath(literalVariable(target, pathVariables), cwd, platform))) return PROTECTED.launcher;
      const label = literalTarget(target, cwd, platform) ?? literalTarget(literalVariable(target, pathVariables), cwd, platform);
      if (label) return label;
    }
    const legacyArgs = commandWords(words);
    const prefixed = prefixedCommandWords(words);
    hasNewPrefixes ||= prefixed != null && prefixed.length !== legacyArgs.length;
    unreadablePrefix ||= prefixed === null && words.some(unreadablePrefixIntent);
    const commandArgs = prefixPass ? prefixed ?? legacyArgs : legacyArgs;
    const [program, ...args] = commandArgs;
    const name = base(program);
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
    if (['alias', 'export', 'declare', 'typeset', 'readonly'].includes(name) || !program && words.every(word => assignment.test(word))) {
      for (const word of program ? args : words) {
        const assignment = /^([a-z_]\w*)=(.*)$/is.exec(word);
        if (!assignment) continue;
        const [, variable, raw] = assignment;
        const value = literalVariable(raw, pathVariables);
        if (name === 'alias') {
          if (launcher.test(base(value))) launcherWrappers.set(variable, [value, '$@']);
          else launcherWrappers.delete(variable);
          continue;
        }
        if (literalPath(value, cwd, platform)) pathVariables.set(variable, value);
        else pathVariables.delete(variable);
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
        const label = await shellTarget(source, cwd, platform, {
          depth: depth + 1, posix: posix && !scriptIsPowerShell, powershell: powershell || scriptIsPowerShell, readScript, getHome,
          inheritedLaunchers: launcherVariables,
        });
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
    // An output directory can replace the managed command, even when the
    // archive or downloader supplies the final name.
    for (const path of paths) {
      if (/\/\.local\/bin$/i.test(literalPath(path, cwd, platform) ?? '') &&
          (/^(?:mv|ln|install|tar|bsdtar|unzip|curl|wget|7z)$/.test(utility) ||
           utility === 'cp' && args.some(arg => /^-[^-]*t|^--target-directory/.test(arg)))) return PROTECTED.shim;
    }
    const recursive = utility === 'find' || utility === 'tar' || utility === 'unzip' ||
      utility === 'rm' && args.some(arg => /^-[a-zA-Z]*[rR]|^--recursive$/.test(arg));
    const terminalEdit = utility === 'plutil' && args.some((arg, i) =>
      (arg === '-replace' || arg === '-insert') && literalVariable(args[i + 1], pathVariables) === terminalKey);
    const treeCopy = utility === 'ditto' || utility === 'rsync' && args.some(arg => arg.startsWith('--delete')) ||
      utility === 'cp' && args.some(arg => /^-[a-zA-Z]*[Rra]|^--recursive$/.test(arg) || launcher.test(base(arg)));
    for (const [index, path] of paths.entries()) {
      const ancestor = recursive || treeCopy || utility === 'rm' || utility === 'remove-item' ||
        (utility === 'mv' || utility === 'move-item') && index < paths.length - 1;
      const resolved = literalVariable(path, pathVariables);
      if (globalPreferences.test(literalPath(resolved, cwd, platform)) &&
          (terminalEdit || utility !== 'plutil' && utility !== 'defaults')) return PROTECTED.launcher;
      if (recursive || treeCopy || utility === 'mv' && index < paths.length - 1 || utility === 'rm' && glob.test(resolved)) {
        const parent = await protectedParent(resolved, cwd, platform, getHome);
        if (parent) return parent;
      }
      const options = { ancestor, defaultsDomain: defaults?.defaultsDomain };
      const label = literalTarget(path, cwd, platform, options) ??
        (resolved !== path && literalTarget(resolved, cwd, platform, options));
      if (label) return label;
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
    if (name === 'cd' || name === 'pushd') {
      const directory = name === 'cd' && !args.length ? '~' : args.find(arg => !arg.startsWith('-'));
      cwd = literalPath(literalVariable(directory, pathVariables), cwd, platform);
      changedDirectory = true;
    }
  }
  const startup = startupWrite(startupPaths, startupTexts, undefined, platform);
  if (startup) return startup;
  for (const { body, parsed } of lexed.substitutions) {
    const label = await shellTarget(body, changedDirectory ? undefined : initialCwd, platform, {
      depth: depth + 1, posix, powershell, parsed, readScript, getHome, inheritedLaunchers: launcherVariables,
    });
    if (label) return label;
  }
  if (launcherCommand && programHeredoc) return PROTECTED.launcher;
  if (unreadablePrefix) return PROTECTED.launcher;
  // A normalized command can add a refusal. The original lexer, argv and
  // directory flow retain the first decision, including their refusal labels.
  if (!prefixPass && hasNewPrefixes) {
    return shellTarget(command, initialCwd, platform, { depth, posix, powershell, parsed: lexed, readScript, getHome, inheritedLaunchers, prefixPass: true });
  }
}

export async function preapprovedWriteTarget(input, options) {
  // Run the preserved decision first. The extended shell scan can only add refusals.
  const baseline = await baseWriteTarget(input, options);
  return baseline ?? additionalWriteTarget(input, options);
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
    return shellTarget(input.command, literalPath(cwd, undefined, dialect), dialect, {
      posix: input.tool !== 'PowerShell', powershell: input.tool === 'PowerShell', readScript, getHome,
    });
  }
}

export const preapprovedWriteDenied = async (input, options) => !!await preapprovedWriteTarget(input, options);
