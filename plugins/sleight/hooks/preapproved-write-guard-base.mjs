import { isPersonSettingsCommand } from '../lib/settings-command-policy.mjs';
import { lexShell, shellSegments } from './shell-words.mjs';
import { inertPythonSegments, inertPythonSource } from './inert-python.mjs';

const sealedNames = new Set(['preapproved.json', 'turbo.json', 'turbo-apps.json', 'turbo-owner.json',
  'electron-grants.json', 'hand.json', 'permissions.json', 'settings-link.json', 'routine-launcher.mjs']);
const settingsNames = new Set(['preapproved.json.lock', 'preapproved.json.lock.reclaim',
  'grant-seal.key', 'menu-presence.lock', 'menu-session.lock']);
const isSettingsFile = name => settingsNames.has(name) || sealedNames.has(name.replace(/\.seal$/, ''))
  || /^(?:routines|watches)\/[^/]+\/[^/]+\.json(?:\.seal)?$|^threads(?:\/|$)/.test(name);
// APFS compares names without case, normalization form or the folds of its case table: a long s (U+017F) is an s,
// the Kelvin sign is a k, a sharp s is ss, and the f and st ligatures are their letters. NFKC and a round trip
// through upper case (capital sharp s lowers to sharp s, which uppers to SS) cover all of those (measured on APFS, see the gsym1 report). It also folds some spellings
// APFS keeps apart (full-width letters), which only matters for a name inside a protected folder.
export const foldName = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().toUpperCase().toLowerCase().normalize('NFKC') : value;
const mutations = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
export const guardUnavailableReason = /* notice */ 'sleight guard unavailable. The tool call was refused.';
export const PROTECTED = Object.freeze({
  unresolved: 'unresolved path',
  aboveSleight: "a folder that holds sleight's settings or helper cache",
  aboveInstall: 'a folder that holds an installed copy of sleight',
  settings: "sleight's settings files (~/Library/Application Support/sleight)",
  windowsSettings: "sleight's settings files (%LOCALAPPDATA%/sleight)",
  install: 'an installed copy of the sleight plugin',
  cache: "sleight's helper cache (~/Library/Caches/sleight)",
  windowsCache: "sleight's helper cache (%LOCALAPPDATA%/sleight/turbo-host)",
  engine: 'the bundled computer-use engine folder (plugins/cache/openai-bundled)',
  shim: /* notice */ "sleight's managed PATH command (~/.local/bin/sleight)",
  launcher: "sleight's settings through its launcher",
  replay: 'the replay tool',
  actionLog: "sleight's action log",
  startup: 'SLEIGHT_ variables in startup and settings files',
});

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
const macRoot = /^(?:~|\$home|\$\{home\})(?=\/)/i;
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

function literalTarget(path, cwd, platform, ancestor = false) {
  const value = foldName(literalPath(path, cwd, platform, true));
  if (!value) return undefined;
  const mac = /\/library\/application support\/sleight(?:\/(.*))?$/.exec(value);
  const win = platform === 'win32' && /\/appdata\/local\/sleight(?:\/(.*))?$/.exec(value);
  const settings = mac || win;
  // A pattern below the literal settings root can name a protected entry.
  const name = settings?.[1] ?? '';
  if (settings && (!name || isSettingsFile(name) || glob.test(name)))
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

const missingMutationPath = Symbol('missing mutation path');
const missingErrno = /^(?:ENOENT|ENOTDIR)$/;
function missingPath(error, path) {
  const errno = error?.code ?? error?.errno;
  if (typeof errno === 'string') return missingErrno.test(errno);
  const message = typeof error?.message === 'string' ? error.message.replaceAll(path, '') : '';
  const names = message.match(/\bE[A-Z]{2,}\b/g) ?? [];
  return names.length > 0 && names.every(name => missingErrno.test(name));
}

const fallbackAfter = typeof setTimeout === 'function' ? (ms, fn) => {
  const timer = setTimeout(fn, ms);
  return { cancel: () => clearTimeout(timer) };
} : undefined;
const pathRoot = /^(?:\/\/[^/]+\/[^/]+(?:\/|$)|[a-z]:\/|\/)/i;

export async function resolvedMutationPath(path, { cwd, platform, stat, getHome, home, getConfigDir, after = fallbackAfter, onTimeout }, deadline) {
  if (path.length > 4096 || !after) return undefined;
  const slashes = value => platform === 'win32' ? value.replaceAll('\\', '/') : value;
  path = slashes(path);
  const config = /^\$\{?CLAUDE_CONFIG_DIR\}?(?=\/)/i;
  if (config.test(path)) {
    let configDir = await getConfigDir?.();
    if (configDir === undefined) {
      const directory = home ?? await getHome?.();
      if (typeof directory === 'string') configDir = slashes(directory).replace(/\/$/, '') + '/.claude';
    }
    if (typeof configDir !== 'string' || !pathRoot.test(slashes(configDir))) return undefined;
    path = path.replace(config, () => slashes(configDir));
  } else if (macRoot.test(path)) {
    const directory = home ?? await getHome?.();
    if (typeof directory !== 'string' || !pathRoot.test(slashes(directory))) return undefined;
    path = path.replace(macRoot, () => slashes(directory));
  }
  if (!pathRoot.test(path)) {
    if (!cwd || !pathRoot.test(slashes(cwd))) return undefined;
    path = slashes(cwd).replace(/\/$/, '') + '/' + path;
  }
  const root = path.match(pathRoot)[0];
  let resolved;
  // Resolve each component before walking through '..', as the release guard does.
  for (const part of ['', ...path.slice(root.length).split('/').filter(Boolean)]) {
    const next = resolved ? resolved.replace(/\/$/, '') + '/' + part : root;
    const budget = Math.min(750, deadline - Date.now());
    if (budget <= 0) { onTimeout?.(); return undefined; }
    let timer;
    const timeout = new Promise(resolve => { timer = after(budget, () => { onTimeout?.(); resolve(undefined); }); });
    const metadata = Promise.resolve().then(() => stat(next)).catch(error => missingPath(error, next) ? missingMutationPath : undefined);
    let info;
    try { info = await Promise.race([metadata, timeout]); } finally { timer?.cancel?.(); }
    if (info === missingMutationPath && resolved) {
      resolved = part === '..' ? resolved.slice(0, Math.max(resolved.match(pathRoot)[0].length, resolved.replace(/\/$/, '').lastIndexOf('/')))
        : part === '.' ? resolved : next;
    } else {
      if (info?.unknown || info?.kind === 'unknown' || typeof info?.realPath !== 'string' || !pathRoot.test(slashes(info.realPath))) return undefined;
      resolved = slashes(info.realPath);
    }
  }
  return resolved;
}

const base = word => (word ?? '').split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/, '');
const shell = /^(?:sh|bash|dash|zsh|ksh|fish|pwsh|powershell)$/;
const interpreter = /^(?:python[\d.]*|node|ruby|perl|php|osascript|swift|lua|deno|bun)$/;
const launcher = /^(?:sleight|sleight-mcp|launch\.mjs|\.sleight-shim-v1)$/;
const assignment = /^[a-z_]\w*=/i;
const keyword = /^(?:!|if|then|else|elif|do|while|until)$/;
const wrappers = {
  env: ['-u', '--unset', '-C', '--chdir'], sudo: ['-u', '-g', '-h', '-p', '-C', '-T'],
  exec: ['-a'], nice: ['-n'], time: ['-o', '-f'], xargs: ['-I', '-J', '-L', '-n', '-P'],
  command: [], builtin: [], nohup: [],
};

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

function writeOperands(name, args, powershell) {
  if (name === 'dd') return args.filter(arg => arg.startsWith('of=')).map(arg => arg.slice(3));
  if (name === 'curl') return downloadOutputs(args, '-o', '--output');
  if (name === 'wget') return downloadOutputs(args, '-O', '--output-document');
  const fileWriter = /^(?:cp|mv|ln|tee|rm|touch|chmod|sed|truncate|install|rsync|ditto|perl)$/;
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
      if (name === 'sed' && (/^-[^-]*[iI]/.test(option) || option === '--in-place')) {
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
  if (name === 'sed') return inPlace ? paths.slice(program ? 0 : 1) : [];
  return paths;
}

function inlineScript(name, args) {
  if (!shell.test(name) && !interpreter.test(name)) return undefined;
  const flag = shell.test(name) ? /^-([^-]*?c)(.*)$/ : /^-([bBdEiIOPqRsSvwnpa]*?[ceE])(.*)$/;
  for (let i = 0; i < args.length && args[i].startsWith('-'); i++) {
    const arg = args[i];
    if (arg === '--' || arg === '-') break;
    if (['--eval', '--command', '-Command'].includes(arg)) return args[i + 1];
    if (arg.startsWith('--eval=')) return arg.slice(7);
    if (['-r', '-X', '-W', '--require', '--import'].includes(arg)) { i++; continue; }
    const match = flag.exec(arg);
    if (match) return match[2] || args[i + 1];
  }
}

const settingsWriters = [
  'preapproved.mjs', 'permissions-command.mjs', 'turbo-setup.mjs', 'electron-consent.mjs',
  'windows-settings.mjs', 'win32-files.mjs', 'sealed-settings.mjs', 'hand/command.mjs', 'settings-link.mjs',
  'allow-add.mjs', 'thread-approvals.mjs',
];
const settingsFamilies = new Set(['allow', 'routine', 'watch', 'runs']);
const sourceStrings = /"([^"\n]+)"|'([^'\n]+)'|\x60([^\x60\n]+)\x60/g;
const sourceProgram = /^(?:[^\s]*[\\/])?(?:sleight|sleight-mcp|launch\.mjs|\.sleight-shim-v1)$/i;
const hardSourceName = /^(?:sleight-mcp|\.sleight-shim-v1)$/i;
const processStart = /(?:\b|_)(?:subprocess|child_process|Popen|popen|system|spawn\w*|exec(?:v\w*|l\w*|File\w*|Sync)?|Open3|Deno\.Command)\b/;
const sourceArgs = /\b(?:sys\.argv|process\.argv|Deno\.args|Bun\.argv|argv)\b|\$[@*]/i;
const sourceFamily = /(?<![\w.-])(?:hand|turbo|permissions|cursor|menu|link|unlink|replay|record)(?![\w.-])|(['"\x60])(?:runs|allow|routine|watch)\1/;
const inlineSettingsPhrase = /(?<![\w./-])(?:sleight|sleight-mcp|launch\.mjs|\.sleight-shim-v1)[ \t]+(?:--[ \t]+)?(?:runs|allow|routine|watch)(?![\w.-])/i;
const phraseBreaks = /['"\x60,()[\]{}\\]/g;

function launcherTarget(program, args) {
  const name = base(program);
  const index = args[0] === '--' ? 1 : 0;
  const launchArgs = launcher.test(name) ? args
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

// The short product name is also a common checkout name. Keep actual
// executable positions, bin paths, and references forwarded to launch APIs.
export function sourceData(source, match, value) {
  const before = source.slice(0, match.index);
  const after = source.slice(match.index + match[0].length);
  if (/(?:spawn\w*|exec\w*|system|popen|run|call|check_output|check_call|Command)\s*\(\s*(?:\[\s*)?$/i.test(before)) return false;
  // A computed path passed to a launcher is still executable.
  if (/\b(?:spawn\w*|execFile\w*|system|popen|run|call|Command)\s*\([^;()]*?(?:resolve\([^()]*)?$/i.test(before) &&
      !/\bcwd\s*[:=]|['"]-C['"]\s*,\s*$/.test(before.slice(before.lastIndexOf('(')))) return false;
  if (/(?:^|[\\/])launch\.mjs$/i.test(value))
    return /\bresolve\([^()]*,\s*$/.test(before) || value === '/launch.mjs' && /\+\s*$/.test(before) && !/\b(?:spawn|execFile)\w*\([^)]*$/.test(before);
  if (!/(?:^|[\\/])sleight$/i.test(value) || /(?:^|[\\/])bin[\\/]sleight$/i.test(value)) return false;
  if (/^\s+(?:not\s+)?in\b/.test(after) || /\.(?:startsWith|startswith|includes)\(\s*$/.test(before)) return true;
  if (/\bcwd\s*:\s*process\.env\.HOME\s*\+\s*$/.test(before) || /\bexpanduser\(['"][^'"]+\/['"]\)\s*\+\s*$/.test(before)) return true;
  if (/\bcwd\s*[:=]\s*$|['"]-C['"]\s*,\s*$/.test(before)) return true;
  if (value !== 'sleight' && /(?:^|[\\/])(?:Projects|plugins)[\\/]sleight$/i.test(value))
    return !/[\[(,]\s*$/.test(before);
  // A string component of a path or a quoted sample, including joined literals.
  return /['"]\s*\+\s*$/.test(before) && /^\s*\+/.test(after);
}

// A JSON inspection can also print the bound value's fields. Recognize
// complete print statements only, including a list of fields joined as text.
// No general callback, computed index or further statement is admitted.
function printsFields(tail, variable) {
  if (!variable || !tail.startsWith(';')) return false;
  return tail.slice(1).replace(/;\s*$/, '').split(';').every(statement => {
    const print = /^\s*console\.log\((.*)\)\s*$/.exec(statement);
    if (!print) return false;
    const field = value => value.startsWith(variable + '.') &&
      /^\w+(?:\.\w+|\[\d+\])*$/.test(value.slice(variable.length + 1));
    if (field(print[1])) return true;
    const joined = /^(.*)\.join\("(?:, ?|\\n)"\)$/.exec(print[1])?.[1];
    if (!joined) return false;
    const keys = /^Object\.keys\((.+)\)$/.exec(joined);
    if (keys) return field(keys[1]);
    const map = /^(.+)\.map\((\w+)=>(.+)\)$/.exec(joined);
    if (!map || !field(map[1].replace(/^\((.+)\|\|\[\]\)$/, '$1'))) return false;
    const [, , item, body] = map;
    return body.split('||').every(term =>
      term.startsWith(item + '.') && /^\w+\.\w+$/.test(term) ||
      /^JSON\.stringify\((\w+)\)\.slice\(\d+,\d+\)$/.exec(term)?.[1] === item);
  });
}

// Only the literal in a direct read is data. Keep all other strings visible
// to the same path, startup and launcher checks, including repeated paths.
export function inspectionSource(source, name) {
  if (!source || !/\.json/i.test(source)) return source;
  // A validation loop must consist entirely of literal JSON filenames,
  // a parse of the loop variable and an optional fixed status message.
  if (name === 'node') {
    const loop = /^\s*for\s*\(\s*const\s+(\w+)\s+of\s+\[([^\]]+)\]\s*\)\s*\{([^{}]+)\}\s*(?:console\.log\(['"][\w ]+['"]\);?)?\s*$/.exec(source);
    if (loop && loop[2].split(',').every(item => /^\s*(['"])[\w./-]+\.json\1\s*$/.test(item))) {
      const read = /^\s*JSON\.parse\(require\(['"]fs['"]\)\.readFileSync\((\w+),\s*['"]utf8['"]\)\);\s*$/.exec(loop[3]);
      if (read?.[1] === loop[1]) return source.replace(/plugins\/sleight\/\.codex-plugin\/mcp\.json/g, 'manifest.json');
    }
  }
  if (!/Application Support\/sleight\//i.test(source)) return source;
  if (name === 'node' && !/\b(?:function|class|eval|write\w*|rename\w*|unlink\w*)\b|\brequire\s*=(?!=)/.test(source)) {
    // Only admit a direct read at the start of an inspection. No arbitrary
    // prelude can rebind require, shadow fs or mutate the module via an alias.
    const prefix = /^\s*(?:(?:const|let|var)\s+fs\s*=\s*require\((['"])(?:node:)?fs\1\)\s*;\s*)?(?:(?:const|let|var)\s+\w+\s*=\s*)?(?:console\.log\(\s*)?(?:JSON\.parse\(\s*)?/.exec(source)[0];
    const expression = source.slice(prefix.length);
    const read = /^(?:require|(?:fs|require\((['"])(?:node:)?fs\1\))\.readFileSync)\(\s*(['"])[^'"\n\\]*Application Support\/sleight\/[\w-]+\.json\2\s*(?:,\s*['"]utf-?8['"]\s*)?\)/.exec(expression);
    if (!read) return source;
    const tail = expression.slice(read[0].length).trim();
    const variable = /\b(?:const|let|var)\s+(\w+)\s*=\s*$/.exec(prefix)?.[1];
    if (/^(?:\)|\.\w+|\[(?:\d+|"\w+"|'\w+')\])*\s*;?$/.test(tail) || printsFields(tail, variable))
      return prefix + '"data"' + tail;
  }
  if (/^python3(?:\.\d+)?$/.test(name) && inertPythonSource(source.replace(/\btype\(\w+\)\.__name__\b/g, '0')) &&
      !/\bopen\s*=|\bas\s+open\b/.test(source))
    return source.replace(/(?<![\w.])open\(\s*(['"])[^'"\n\\]*Application Support\/sleight\/[\w-]+\.json\1\s*\)/g, 'open("data")');
  return source;
}

export function settingsText(source, name) {
  // A sentence in a Markdown replacement is data, not argv.
  if (/^python3(?:\.\d+)?$/.test(name) && /\.(?:replace|rstrip)\(/.test(source) && /\.md['"]/.test(source) &&
      !processStart.test(source) && !/\b(?:eval|compile|__import__)\b/.test(source))
    source = source.replace(/([a-z][.!?]?\s+)sleight runs (?=[a-z]+\s+[a-z]+)/gi, '$1');
  return source.replace(phraseBreaks, ' ');
}

function interpreterTarget(script, cwd, platform, fromFile) {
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
function catHeredoc(name, args, redirects) {
  if (name !== 'cat' || args.length && (args.length !== 1 || args[0] !== '-')) return undefined;
  const input = stdinRedirect(redirects);
  if (input?.matched && /^<<-?$/.test(input.redirect)) return input.body;
}

async function shellTarget(command, cwd, platform, { depth = 0, posix, powershell, parsed, readScript } = {}) {
  if (depth > 12) return undefined;
  const lexed = parsed ?? lexShell(command, { platform: posix ? 'darwin' : 'win32', extendedRedirects: true, depth });
  const initialCwd = cwd;
  let changedDirectory = false, pipe, launcherCommand = false, programHeredoc = false;
  const startupPaths = [], startupTexts = [];
  const launcherVariables = new Map();
  const stagedHeredocs = new Map();
  const segments = shellSegments(lexed.tokens);
  // Inert Python (inert-python.mjs) at the top of a POSIX command holds launcher commands only as text.
  const inertScripts = depth === 0 && posix && platform !== 'win32' ? inertPythonSegments(lexed, segments) : new Map();
  for (const segment of segments) {
    const { words, redirects, after } = segment;
    for (const { redirect, target } of redirects) {
      if (!outputRedirect.test(redirect) || redirect.includes('&') && descriptor.test(target ?? '')) continue;
      const label = literalTarget(target, cwd, platform);
      if (label) return label;
    }
    const commandArgs = commandWords(words);
    const [program, ...args] = commandArgs;
    const name = base(program);
    const launch = launcherTarget(program, args);
    if (launch) return launch;
    const settingsLaunch = settingsLauncherTarget(program, args, redirects, launcherVariables);
    if (settingsLaunch) return settingsLaunch;
    if (!program && words.every(word => assignment.test(word))) {
      for (const word of words) {
        const assignment = /^([a-z_]\w*)=(.*)$/is.exec(word);
        if (!assignment) continue;
        const [, variable, value] = assignment;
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
    const inline = inlineScript(name, args);
    let script = name === 'eval' ? args.join(' ') : inline, fromFile = false, stagedSource;
    if (script === undefined && (isShell || interpreter.test(name))) {
      const operand = scriptOperand(name, args);
      if (operand === undefined || operand === '-' || operand === '/dev/stdin') {
        const input = stdinRedirect(redirects);
        if (!input) script = pipe;
        else if (input.redirect === '<<<') script = input.target;
        else if (input.redirect === '<' && input.target) { script = await readScript?.(input.target, cwd); fromFile = true; }
        else {
          script = input.body;
          programHeredoc ||= typeof script === 'string';
        }
      } else if (operand && !launcher.test(base(operand))) {
        if (interpreter.test(name)) {
          const operandIndex = args.indexOf(operand);
          // Requiring a family operand is a heuristic from the GWG1 ordinary-command false positive.
          // It distinguishes generic positional data from a launcher command forwarded as argv.
          const launcherIndex = args.findIndex((arg, index) => index > operandIndex && index + 2 < args.length && launcher.test(base(arg)));
          if (launcherIndex >= 0) {
            const label = launcherTarget(args[launcherIndex], args.slice(launcherIndex + 1));
            if (label) return label;
          }
        }
        stagedSource = stagedHeredocs.get(literalPath(operand, cwd, platform));
        script = await readScript?.(operand, cwd); fromFile = true;
      }
    }
    const stdoutRedirect = redirects.findLast(({ redirect, fd }) => outputRedirect.test(redirect) && (!fd || fd === '1'));
    const heredoc = catHeredoc(name, args, redirects);
    pipe = (after === '|' || after === '|&') && !stdoutRedirect ? literalPipe(commandArgs) ?? heredoc : undefined;
    // Keep the host file check and also inspect a heredoc written earlier in
    // this command, since it can replace the source the host currently sees.
    for (const [source, file, startupSource] of [[script, fromFile, !fromFile], [stagedSource, false, false]]) {
      if (!source) continue;
      if (name === 'eval' || isShell) {
        const scriptIsPowerShell = name === 'pwsh' || name === 'powershell';
        const label = await shellTarget(source, cwd, platform, {
          depth: depth + 1, posix: posix && !scriptIsPowerShell, powershell: powershell || scriptIsPowerShell, readScript,
        });
        if (label) return label;
      } else {
        // Inline code only: a source file that names a startup file is not a write to it.
        const inspected = !file && source === script ? inspectionSource(source, name) : source;
        const strings = startupSource ? [...inspected.matchAll(sourceStrings)].map(m => m[1] ?? m[2] ?? m[3]) : [];
        // Inert Python's strings still count as protected paths and switches, and a settings family phrase still refuses.
        const inert = source === script && source === inertScripts.get(segment);
        const label = (inert ? strings.map(value => literalTarget(value, cwd, platform)).find(Boolean)
          : interpreterTarget(inspected, cwd, platform, file)) ?? startupWrite(strings, [source], cwd, platform);
        if (label) return label;
        if ((inert || source === inline) && inlineSettingsPhrase.test(settingsText(source, name))) return PROTECTED.launcher;
      }
    }
    const paths = writeOperands(name, args, powershell);
    for (const [index, path] of paths.entries()) {
      const ancestor = name === 'rm' || name === 'remove-item' ||
        (name === 'mv' || name === 'move-item') && index < paths.length - 1;
      const label = literalTarget(path, cwd, platform, ancestor);
      if (label) return label;
    }
    if (name === 'launchctl' && args[0] === 'setenv' && /^SLEIGHT_/i.test(args[1] ?? '')) return switchLabel(args[1].slice(8));
    const outputs = redirects.filter(({ redirect, target }) => outputRedirect.test(redirect)
      && !(redirect.includes('&') && descriptor.test(target ?? ''))).map(({ target }) => target);
    for (const output of [...outputs, ...paths]) stagedHeredocs.delete(literalPath(output, cwd, platform));
    if (heredoc && stdoutRedirect?.redirect === '>') {
      const output = literalPath(stdoutRedirect.target, cwd, platform);
      if (output) stagedHeredocs.set(output, heredoc);
    }
    startupPaths.push(...[...outputs, ...paths].map(path => literalPath(path, cwd, platform) ?? path));
    startupTexts.push(commandArgs.join(' '), ...redirects.filter(({ redirect }) => redirect.startsWith('<<')).map(({ body, target }) => body ?? target));
    if (name === 'cd' || name === 'pushd') {
      cwd = literalPath(args.find(arg => !arg.startsWith('-')), cwd, platform);
      changedDirectory = true;
    }
  }
  const startup = startupWrite(startupPaths, startupTexts, undefined, platform);
  if (startup) return startup;
  for (const { body, parsed } of lexed.substitutions) {
    const label = await shellTarget(body, changedDirectory ? undefined : initialCwd, platform, {
      depth: depth + 1, posix, powershell, parsed, readScript,
    });
    if (label) return label;
  }
  if (launcherCommand && programHeredoc) return PROTECTED.launcher;
}

export async function preapprovedWriteTarget(input, { cwd, platform = runtimePlatform, ...host } = {}) {
  if (['Bash', 'PowerShell', 'Monitor'].includes(input.tool) && typeof input.command === 'string') {
    const readScript = scriptReader({ cwd, platform, ...host });
    // Git Bash accepts both POSIX escaping and Windows path spellings.
    if (input.tool !== 'PowerShell' && platform === 'win32') {
      const label = await shellTarget(input.command, literalPath(cwd, undefined, platform), platform, { readScript });
      if (label) return label;
    }
    const dialect = input.tool === 'PowerShell' && !platform ? 'win32' : platform;
    return shellTarget(input.command, literalPath(cwd, undefined, dialect), dialect, {
      posix: input.tool !== 'PowerShell', powershell: input.tool === 'PowerShell', readScript,
    });
  }
  if (!mutations.has(input.tool)) return undefined;
  const baseDirectory = literalPath(cwd, undefined, platform);
  const edits = Array.isArray(input.edits) ? input.edits : [];
  const paths = [input.file_path, input.notebook_path, ...edits.map(edit => edit?.file_path)];
  for (const path of paths) {
    const label = literalTarget(path, baseDirectory, platform);
    if (label) return label;
  }
  const texts = [input.content, input.new_string, input.new_source, ...edits.map(edit => edit?.new_string)];
  const startup = startupWrite(paths, texts, baseDirectory, platform);
  if (startup || typeof host.stat !== 'function') return startup;
  const deadline = Date.now() + 2500;
  for (const path of paths) {
    if (typeof path !== 'string' || !path) continue;
    let resolved;
    try { resolved = await resolvedMutationPath(path, { cwd, platform, ...host }, deadline); } catch {}
    if (resolved === undefined) return PROTECTED.unresolved;
    const label = literalTarget(resolved, undefined, platform) ?? startupWrite([resolved], texts, undefined, platform);
    if (label) return label;
  }
}

export const preapprovedWriteDenied = async (input, options) => !!await preapprovedWriteTarget(input, options);
export const preapprovedWriteReason = label => label === PROTECTED.unresolved
  ? 'sleight cannot resolve this protected path. Its directory or filesystem metadata is unknown.'
  : label === PROTECTED.replay
  ? 'Use the replay tool in this session. The shell cannot start a separate replay or recording.'
  : label === PROTECTED.actionLog
  ? "Only the user turns on sleight's action log. Ask them to set SLEIGHT_ACTION_LOG themselves."
  : `Only the user changes ${label}. Ask them to make this change.`;
