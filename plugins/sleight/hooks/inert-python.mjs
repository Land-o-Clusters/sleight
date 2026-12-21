// Inert Python: a script that can't start a process, reach code it doesn't name, or write a file, in a command that
// can't run what it prints. Its strings that read like launcher commands are text, as echo's are. The write guard still
// checks its strings as protected paths and SLEIGHT_ switches, and a launcher name beside a settings family
// (allow, routine, watch, runs), which 1.6.4 and 2.0 refuse in any program text.

// Modules an inert script may import. On Python 3.9, 3.14 and 3.15, no attribute chain from these that avoids the
// denied names below reaches a process start, a code runner, a frame, or builtins (gguard1 walk, 2026-12-10).
const modules = new Set(['re', 'json', 'pathlib', 'textwrap', 'datetime', 'time', 'math', 'csv', 'collections',
  'itertools', 'hashlib', 'base64', 'difflib', 'fnmatch', 'glob', 'unicodedata', 'statistics', 'random', 'html',
  'string', 'shlex', 'io']);

// Names that lead to a process, to code from text, or to objects by computed name: any dunder, the builtins that run or
// look up code, process and module names, frame and code attributes, and the types that build functions from bytecode.
// Matched loosely: a longer name that contains one counts too. A bare compile() is the builtin; re.compile is fine.
// Writing file content counts too: Python imports from the working folder first, including the stdlib's lazy imports
// (traceback on an uncaught error in 3.13+, _strptime, pwd), so a script that writes json.py or traceback.py can run
// it (gguard1 commit review). Only an open() that plainly reads is allowed (readOpens); FileIO and write_text or
// write_bytes are not, so an inert script can read and print but not write.
const reach = new RegExp([
  'open', 'fileio', 'write_text', 'write_bytes',
  '__', 'import', 'exec', 'eval', 'spawn', 'system', 'popen', 'fork', 'subprocess', 'posix', 'ctypes', 'builtin',
  'bltns', 'getattr', 'setattr', 'delattr', 'attrgetter', 'methodcaller', 'globals', 'locals', 'breakpoint', '_frame',
  '_code', 'f_back', 'f_builtins', 'f_globals', 'f_locals', 'modules', 'loader', 'resolve_name', 'get_field',
  'formatter', 'inspect', 'pickle', 'marshal', 'shelve', 'pdb', 'timeit', 'interact', 'runsource', 'runcode', 'pager',
  'webbrowser', 'startfile', 'codetype', 'functiontype', 'lambdatype', 'config', 'mock',
  '\\b_*sys', '\\b_*(?:os|nt|gc|pty|types|vars|help|locate)\\b', '(?<!\\.\\s*)\\bcompile\\b',
].join('|'), 'i');

// One import statement at the start of a line or after ; or :, as the blanked code shows it.
const importStatement = /(^|[;:])([ \t]*)(?:from[ \t]+([^\s;]+)[ \t]+import[ \t]+(\([^)]*\)|[^;\n]*)|import[ \t]+([^;\n]*))/gm;
const importItem = /^\s*([A-Za-z_]\w*)(?:\s+as\s+[A-Za-z_]\w*)?\s*$/;

function stringEnd(source, start, close) {
  for (let j = start; ; ) {
    if (j >= source.length) return undefined;
    if (source[j] === '\\') { j += 2; continue; }
    if (close.length === 1 && /[\r\n]/.test(source[j])) return undefined;
    if (source.startsWith(close, j)) return j;
    j++;
  }
}

// An f-string or t-string's replacement fields as code, its literal text blanked. Fields that hold a quote, a comment
// or a backslash end the scan (Python 3.12 nests strings there), as does a backslash before a brace.
function formattedFields(source, start, close) {
  let fields = '', depth = 0;
  for (let j = start; ; ) {
    if (j >= source.length) return undefined;
    const c = source[j];
    if (close.length === 1 && /[\r\n]/.test(c)) return undefined;
    if (depth === 0) {
      if (source.startsWith(close, j)) return { fields, end: j };
      if (c === '\\') {
        if ('{}'.includes(source[j + 1] ?? '')) return undefined;
        j += 2; continue;
      }
      if (c === '{' || c === '}') {
        if (source[j + 1] === c) { j += 2; continue; }
        if (c === '}') return undefined;
        depth = 1; fields += ' '; j++; continue;
      }
      j++; continue;
    }
    if (`"'#\\`.includes(c)) return undefined;
    if (c === '{') depth++;
    else if (c === '}') depth--;
    fields += depth ? c : ' ';
    j++;
  }
}

/** Python source with string literals and comments blanked, or undefined where this lexer is unsure. Python compiles
 *  the whole -c, stdin or file source before running any of it, so source it can't parse runs nothing. */
export function pythonCode(source) {
  let code = '';
  for (let i = 0; i < source.length;) {
    const c = source[i];
    if (c === '#') {
      const end = source.slice(i).search(/[\r\n]/);
      i = end < 0 ? source.length : i + end;
      continue;
    }
    if (c !== '"' && c !== "'") { code += c; i++; continue; }
    const prefix = /[\p{L}\p{N}_]*$/u.exec(code)[0].normalize('NFKC');
    const close = source.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
    const start = i + close.length;
    if (/^(?:[fFtT][rR]?|[rR][fFtT])$/.test(prefix)) {
      const formatted = formattedFields(source, start, close);
      if (!formatted) return undefined;
      code += formatted.fields + ' 0 ';
      i = formatted.end + close.length;
      continue;
    }
    const end = stringEnd(source, start, close);
    if (end === undefined) return undefined;
    code += ' 0 '; // A placeholder value, so a string argument still counts as one.
    i = end + close.length;
  }
  return code;
}

// PEP 263: a coding declaration on line 1 or 2 changes how the rest decodes (utf-7 can spell any name).
const coding = /^[ \t\f]*#.*?coding[:=]/m;

/** Python that imports only the allowed modules and names nothing in reach. */
export function inertPythonSource(source) {
  if (typeof source !== 'string' || coding.test(source.split(/\r\n?|\n/, 2).join('\n'))) return false;
  const code = pythonCode(source)?.normalize('NFKC');
  if (code === undefined || /\\\r?\n/.test(code)) return false;
  let valid = true;
  const rest = code.replace(importStatement, (statement, lead, indent, from, names, list) => {
    const items = (from ? names.replace(/^\(|\)$/g, '') : list).split(',');
    if (from && items.at(-1).trim() === '' && names.startsWith('(')) items.pop();
    valid &&= (from ? modules.has(from) : true) && items.every(item => {
      const match = importItem.exec(item);
      return match && (from || modules.has(match[1])) && !reach.test(item.replace(/\bas\b/, ' '));
    });
    return lead + ' '.repeat(statement.length - lead.length);
  });
  return valid && !reach.test(readOpens(rest));
}

// A read is open(path) with one argument, or path.open() with none, plus only encoding, errors or newline. Each such
// call's name is blanked; any other open (a mode, an opener, *args, an alias) stays for the reach check to refuse.
function readOpens(code) {
  let out = code;
  for (const match of code.matchAll(/(\.\s*)?\bopen(\s*)\(/g)) {
    let depth = 0, end = -1;
    for (let j = match.index + match[0].length - 1; j < code.length; j++) {
      if ('([{'.includes(code[j])) depth++;
      else if (')]}'.includes(code[j]) && --depth === 0) { end = j; break; }
    }
    if (end < 0) continue;
    const args = [], inner = code.slice(match.index + match[0].length, end);
    let level = 0, start = 0;
    for (let j = 0; j <= inner.length; j++) {
      if (j === inner.length || inner[j] === ',' && level === 0) { args.push(inner.slice(start, j).trim()); start = j + 1; }
      else if ('([{'.includes(inner[j])) level++;
      else if (')]}'.includes(inner[j])) level--;
    }
    if (args.at(-1) === '') args.pop();
    const keywords = args.filter(arg => /^[A-Za-z_]\w*\s*=(?!=)/.test(arg));
    const positional = args.length - keywords.length;
    if (args.some(arg => arg.startsWith('*')) || positional !== (match[1] ? 0 : 1) ||
        !keywords.every(arg => /^(?:encoding|errors|newline)\s*=/.test(arg))) continue;
    const word = match.index + match[0].indexOf('open');
    out = out.slice(0, word) + '    ' + out.slice(word + 4);
  }
  return out;
}

const python = /^(?:\/usr\/bin\/python3|python3(?:\.\d+)?)$/;
const safeFlag = /^-[IEsSBuqOPb]+$/;
const assignment = /^[a-z_]\w*=/i;
// Commands that only read or print: none runs a program or a file.
const quiet = new Set(['cd', 'echo', 'printf', 'cat', 'head', 'tail', 'wc', 'ls', 'grep', 'diff', 'true', 'false',
  'test', '[', 'pwd', 'date', 'sleep', 'mkdir']);

// The exact script a python segment runs: the -c word when the shell passes it unchanged, or a quoted heredoc (an
// unquoted one only without $, backticks or backslashes). Nothing else may follow the flags but argv data.
function pythonScript({ words, redirects, expanding }) {
  // Only bare names and the system interpreter: a path such as ./tools/python3 may be any program (Astra review).
  if (!python.test(words[0] ?? '')) return undefined;
  const args = words.slice(1);
  let i = 0;
  while (i < args.length && safeFlag.test(args[i])) i++;
  if (args[i] === '-c') {
    const code = args[i + 1];
    return code === undefined || expanding.has(code) || expanding.has('-c') || /[$\x60]/.test(code) ? undefined : code;
  }
  if (i < args.length && args[i] !== '-') return undefined;
  const input = redirects.findLast(({ redirect, fd }) => redirect.startsWith('<') && (!fd || fd === '0'));
  if (input?.redirect !== '<<' || !input.matched || typeof input.body !== 'string') return undefined;
  return input.quoted || !/[$\x60\\]/.test(input.body) ? input.body : undefined;
}

const quietOutput = ({ redirect, target }) => !/^(?:>|<>)/.test(redirect) || target === '/dev/null' ||
  redirect.includes('&') && /^(?:[12]|-)$/.test(target ?? '');

/** Each python segment of a top-level POSIX command whose script is inert and whose output and files nothing in the
 *  same command can run, mapped to that script. Any pipe, substitution, group, output file, PYTHON variable, or a
 *  segment that isn't python or a quiet reader leaves the map empty. */
export function inertPythonSegments(lexed, segments) {
  const found = new Map();
  if (lexed.uncertain || lexed.unsafeLines || lexed.substitutions.length) return found;
  if (lexed.tokens.some(({ op }) => ['|', '|&', '(', ')', '{', '}'].includes(op))) return found;
  for (const segment of segments) {
    const { words, redirects } = segment;
    if (words.some(word => /PYTHON/.test(word)) || !redirects.every(quietOutput)) return new Map();
    // Any assignment (PATH=/x python3, or PATH=/x; on its own) can change which program a name runs (Sonnet review).
    if (assignment.test(words[0] ?? '')) return new Map();
    const program = words[0];
    if (program === undefined) continue;
    if (quiet.has(program)) continue;
    const script = pythonScript(segment);
    if (script === undefined || !inertPythonSource(script)) return new Map();
    found.set(segment, script);
  }
  return found;
}
