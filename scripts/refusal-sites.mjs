#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const driverPath = 'plugins/sleight/lib/mac-driver/';
const nativePath = driverPath + 'native/';
const root = new URL('../', import.meta.url);
const native = new URL(nativePath, root);
export const registryURL = new URL(driverPath + 'refusal-sites.json', root);
export const constantsURL = new URL('DriverRefusalSites.swift', native);
export const decoderURL = new URL(driverPath + 'refusal-site-ids.mjs', root);
export const swiftFile = /^Driver[A-Za-z0-9]*\.swift$/;

// BASE recorded these wrapper coordinates even though these calls emit the
// caller's ID. Keep the historical rows and continue forwarding the caller.
export const forwarded = new Map([
  [70013, 'windowFaultForwarder'], [70019, 'responderFaultForwarder'],
]);

export function readSwiftSources(directory = native) {
  return new Map(readdirSync(directory).filter(file => swiftFile.test(file)).sort()
    .map(file => [file, readFileSync(new URL(file, directory), 'utf8')]));
}

// Mask comments and strings without moving offsets or line breaks. The
// codemod uses these offsets to change only the relevant Swift arguments.
function maskSwift(source) {
  const delimiter = /\/\/|\/\*|#*"""|#*"|[()]/g;
  const comment = /\/\*|\*\//g;
  const blanks = match => match.replace(/[^\r\n]/g, ' ');
  const parts = [];
  let end = 0;

  function skip(from, interpolation = false) {
    let depth = 0;
    delimiter.lastIndex = from;
    for (let token; (token = delimiter.exec(source));) {
      const start = token.index, after = delimiter.lastIndex, value = token[0];
      let next;
      if (value === '//') {
        const newline = source.indexOf('\n', after);
        next = newline < 0 ? source.length : newline;
      } else if (value === '/*') {
        comment.lastIndex = after;
        let nesting = 1;
        for (let edge; nesting && (edge = comment.exec(source));) {
          nesting += edge[0] === '/*' ? 1 : -1;
        }
        assert.equal(nesting, 0, 'unclosed Swift comment');
        next = comment.lastIndex;
      } else if (value.includes('"')) {
        const hashes = value.slice(0, value.indexOf('"'));
        const close = value.slice(hashes.length) + hashes;
        const escape = '\\' + hashes;
        next = after;
        while (next < source.length && !source.startsWith(close, next)) {
          if (source.startsWith(escape, next)) {
            next += escape.length;
            next = source[next] === '(' ? skip(next + 1, true) : next + 1;
          } else next++;
        }
        assert.ok(source.startsWith(close, next), 'unclosed Swift string');
        next += close.length;
      } else if (interpolation && value === '(') {
        depth++;
      } else if (interpolation && value === ')' && depth-- === 0) {
        return after;
      }
      if (next !== undefined) {
        if (!interpolation) {
          parts.push(source.slice(end, start), blanks(source.slice(start, next)));
          end = next;
        }
        delimiter.lastIndex = next;
      }
    }
    assert.ok(!interpolation, 'unclosed Swift string interpolation');
  }

  skip(0);
  return parts.join('') + source.slice(end);
}

function callEnd(masked, open) {
  let depth = 1;
  for (let at = open + 1; at < masked.length; at++) {
    if (masked[at] === '(') depth++;
    if (masked[at] === ')' && --depth === 0) return at;
  }
  throw Error('unclosed refusal site call');
}

export function refusalCalls(file, source) {
  const masked = maskSwift(source), calls = [];
  const pattern = /\bDriverFault(?:\.init)?\s*\(|\bdriverKeyboard(?:Responder|Window)Fault\s*\(|\.driverProxy\s*\(|\bDriverRowEditorSample\.fault\s*\(|\bthrow\s+(?:Self\.)?fault\s*\(|\bDriverRefusalDiagnostics\.site\s*\(|\bverify\s*\(\s*(?:hitAge|age)\s*,|\bDriverSite\.\w+\.rawValue\b/g;
  for (const match of masked.matchAll(pattern)) {
    const kind = match[0];
    if (/\bfunc\s*$/.test(masked.slice(Math.max(0, match.index - 12), match.index))) continue;
    if (kind.startsWith('throw') && file !== 'DriverRowEditor.swift') continue;
    if (kind.startsWith('DriverSite.')) {
      calls.push({ kind: 'comparison', start: match.index, end: match.index + kind.length,
        name: kind.split('.')[1] });
      continue;
    }
    const open = match.index + kind.indexOf('(');
    const end = callEnd(masked, open);
    const args = masked.slice(open + 1, end);
    // The BASE timing-only lookup is outside the refusal census.
    if (kind.startsWith('DriverRefusalDiagnostics.site') && !args.includes('#filePath')) continue;
    calls.push({ kind, start: match.index, open, end, args });
  }
  return calls;
}

function sourceLine(source, at) {
  return source.slice(0, at).split('\n').length;
}

function sourceHint(file, call, source) {
  const stem = file.slice(6, -6);
  const prefix = stem[0].toLowerCase() + stem.slice(1);
  const args = source.slice(call.open + 1, call.end);
  const literal = /^\s*"([\w-]+)"/.exec(args)?.[1];
  const step = /(?:\bstep=|^"[\w-]+",\s*")([\w-]+)/.exec(args)?.[1];
  const hint = forwarded.get(call.id) ??
    (call.kind.startsWith('DriverRefusalDiagnostics.site') ? 'comparison' :
      call.kind.startsWith('.driverProxy') ? 'verifyAfterProxy' + /^\s*(\d+)/.exec(args)?.[1] :
        call.kind.startsWith('verify') ? (args.startsWith('hitAge') ? 'hitAge' : 'witnessAge') :
          step ?? literal ?? 'fault');
  const words = hint.split(/[_-]/);
  return prefix + words.map(word => {
    if (word === word.toUpperCase()) word = word.toLowerCase();
    return word[0].toUpperCase() + word.slice(1);
  }).join('');
}

function replaceExpected(source, search, replacement, count = 1) {
  assert.equal(source.split(search).length - 1, count, search);
  return source.replaceAll(search, replacement);
}

function migratePlumbing(file, source) {
  let result = source;
  const edit = (search, replacement, count) => {
    result = replaceExpected(result, search, replacement, count);
  };
  if (file === 'DriverValues.swift') {
    edit('siteFile: String = #filePath, siteLine: Int = #line', 'site: DriverSite = .unregistered');
    edit('diagnosticSite = DriverRefusalDiagnostics.site(siteFile, siteLine)', 'diagnosticSite = site.rawValue');
    edit('Source locations\n// identify', 'Stable site IDs\n// identify');
    edit('static func site(_ file: String, _ line: Int) -> Int', 'static func boundWindowTimingSite(_ file: String, _ line: Int) -> Int');
    edit('DriverRefusalDiagnostics.site(file, line)', 'DriverRefusalDiagnostics.boundWindowTimingSite(file, line)');
  }
  if (file === 'DriverCompoundBackground.swift') {
    edit('siteFile: String = #filePath, siteLine: Int = #line', 'site: DriverSite = .unregistered', 2);
    edit('siteFile: siteFile, siteLine: siteLine', 'site: site', 2);
  }
  if (file === 'DriverRowEditor.swift') {
    edit('file: String = #filePath, line: Int = #line', 'site: DriverSite = .unregistered');
    edit('siteFile: file, siteLine: line', 'site: site');
  }
  if (file === 'DriverProtocol.swift') {
    edit('file: String = #filePath, line: Int = #line', 'site: DriverSite');
    edit('record["site"] = DriverRefusalDiagnostics.site(file, line)', 'record["site"] = site.rawValue');
  }
  if (file === 'DriverInputRegistrar.swift') {
    edit('verifyAfterHitAge = { age, file, line in', 'verifyAfterHitAge = { age, site in');
    edit('file: file, line: line)', 'site: site)');
  }
  if (file === 'DriverPointer.swift' || file === 'DriverFocusBelief.swift') {
    edit('((Double, String, Int) -> Void)?', '((Double, DriverSite) -> Void)?');
  }
  return result;
}

function editCall(call, name) {
  if (call.kind.startsWith('DriverRefusalDiagnostics.site')) {
    return [call.start, call.end + 1, 'DriverSite.' + name + '.rawValue'];
  }
  if (call.kind.startsWith('verify')) {
    return [call.open + 1, call.end, call.args.split(',')[0] + ', .' + name];
  }
  return [call.end, call.end, ', site: .' + name];
}

function migrate(sources, base) {
  const values = sources.get('DriverValues.swift');
  const files = JSON.parse(/static let files: \[String\] = (\[[^\n]+)/.exec(values)[1]);
  const names = {}, namesById = new Map(), touched = new Set();
  const migrated = new Map();
  for (const [file, source] of sources) {
    const edits = [];
    for (const call of refusalCalls(file, source)) {
      const line = sourceLine(source, call.start);
      const index = files.indexOf(file);
      const id = (index + 1) * 10000 + line;
      if (index < 0) {
        edits.push(editCall(call, 'unregistered'));
        continue;
      }
      assert.deepEqual(base.sites[id], [file, line], 'unmapped BASE call ' + file + ':' + line);
      touched.add(id);
      let name = namesById.get(id);
      if (!name) {
        const stem = sourceHint(file, { ...call, id }, source);
        name = stem;
        for (let suffix = 2; Object.hasOwn(names, name); suffix++) name = stem + suffix;
        names[name] = id;
        namesById.set(id, name);
      }
      if (!forwarded.has(id)) edits.push(editCall(call, name));
    }
    let result = source;
    for (const [from, to, replacement] of edits.reverse()) {
      result = result.slice(0, from) + replacement + result.slice(to);
    }
    migrated.set(file, migratePlumbing(file, result));
  }
  assert.deepEqual([...touched].sort(), Object.keys(base.sites).map(Number).sort(), 'BASE site coverage');
  return { registry: { ...base, names }, sources: migrated };
}

export function swiftConstants(registry) {
  const cases = Object.entries(registry.names).map(([name, id]) => '    case ' + name + ' = ' + id);
  return '// Generated by scripts/refusal-sites.mjs. Keep issued IDs.\n' +
    'enum DriverSite: Int {\n    case unregistered = 0\n' + cases.join('\n') + '\n}\n';
}

export const javascriptConstants = `// Generated by scripts/refusal-sites.mjs. Keep issued IDs.
import registry from './refusal-sites.json' with { type: 'json' };

export const REFUSAL_SITE = Object.freeze(registry.names);
const names = new Map(Object.entries(REFUSAL_SITE).map(([name, id]) => [id, name]));

export function decodeRefusalSite(id) {
  const name = names.get(id);
  if (name === undefined) return;
  const [file, line] = registry.sites[id];
  return { name, file, line };
}
`;

function baseSources(ref) {
  const git = args => execFileSync('/usr/bin/git', args, { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const sha = git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).trim();
  const prefix = sha + ':';
  const files = git(['ls-tree', '--name-only', prefix + nativePath]).trim().split('\n').filter(file => swiftFile.test(file));
  const sources = new Map(files.map(file => [file, git(['show', prefix + nativePath + file])]));
  return migrate(sources, JSON.parse(git(['show', prefix + driverPath + 'refusal-sites.json'])));
}

export function writeConstants(registry) {
  const current = readFileSync(registryURL, 'utf8');
  const previousSites = current.slice(current.indexOf('  "sites": {'), current.indexOf('\n  "core":'));
  const previousIds = [...previousSites.matchAll(/^    "(\d+)": \[/gm)].map(match => match[1]);
  const ids = [...new Set([...previousIds, ...Object.keys(registry.sites)])];
  const rows = ids.map(id => '    "' + id + '": ' + JSON.stringify(registry.sites[id], null, 2).replaceAll('\n', '\n    '));
  const text = JSON.stringify(registry, null, 2)
    .replace(/(?<=  "sites": \{\n)[\s\S]*?(?=\n  \},\n  "core":)/, rows.join(',\n'));
  writeFileSync(registryURL, text + '\n');
  writeFileSync(constantsURL, swiftConstants(registry));
  writeFileSync(decoderURL, javascriptConstants);
}

function main([mode, arg, extra]) {
  const registry = JSON.parse(readFileSync(registryURL, 'utf8'));
  if (mode === '--migrate' && !arg) {
    assert.equal(registry.names, undefined, 'BASE sources already migrated');
    const migrated = migrate(readSwiftSources(), registry);
    for (const [file, source] of migrated.sources) {
      const url = new URL(file, native);
      if (readFileSync(url, 'utf8') !== source) writeFileSync(url, source);
    }
    writeConstants(migrated.registry);
  } else if (mode === '--replay' && arg && !extra) {
    const replay = baseSources(arg);
    assert.deepEqual(registry, replay.registry);
    assert.deepEqual(readSwiftSources(), new Map([...replay.sources, ['DriverRefusalSites.swift', swiftConstants(registry)]]));
    assert.equal(readFileSync(decoderURL, 'utf8'), javascriptConstants);
    console.log('Replayed ' + Object.keys(registry.sites).length + ' BASE sites byte-for-byte');
  } else {
    throw Error('Usage: node scripts/refusal-sites.mjs --migrate | --replay BASE');
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2));
}
