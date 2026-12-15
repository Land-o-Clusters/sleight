import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODULES_REL } from './setup.mjs';

// The installed browser-service discovery counter starts at 1 and emits
// String(counter++). Dot is the sole literal override. Refuse aliases such as iab:
// get_browser_documentation resolves them to the allocated numeric ID first.
const BROWSER_ID_SOURCE = '(?:dot|[1-9][0-9]{0,15})';
const BROWSER_ID = new RegExp(`^${BROWSER_ID_SOURCE}$`);
const validBrowserId = id => BROWSER_ID.test(id) && (id === 'dot' || Number.isSafeInteger(Number(id)));
const LENGTH_MARGIN = 1024;
const VALIDATED = Symbol('canonical engine documentation');
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 26.1212's API reference compaction, copied from the bundle as data: strings and comments stay, a two-space indent
// becomes one, a semicolon before a comment or line end goes, and ": ", " | " and " = " lose their spaces. The
// bundle must carry this exact pattern (COMPACT_PATTERN) for the validator to apply it.
const COMPACT = /(\/\/[^\n]*|"[^"]*"|'[^']*'|`[^`]*`)|^ {2}|;(?= \/\/|$)|: (?!Promise\b)| \| |(?<!>) = /gm;
const COMPACT_PATTERN = String(COMPACT);
const compacted = text => text.includes('\\') || text.includes('${') || text.includes('/*') ? text
  : text.replace(COMPACT, (match, kept) => kept ?? (match === '  ' ? ' ' : match === ';' ? '' : match.trim()));

// No engine module is imported or executed. read_documentation.js reads these files;
// create_documentation.js joins core + confirmations with one newline, and
// create_bootstrap_emitter.js optionally appends audio with one newline.
export function loadInstalledDocumentation({ app = process.env.SLEIGHT_CHATGPT_APP || '/Applications/ChatGPT.app', read = readFileSync, platform = process.platform } = {}) {
  const modules = join(app, MODULES_REL), cua = join(modules, '@oai/cua'), src = join(cua, 'dist/lib/js/oai_js_cua/src');
  const doc = name => read(join(cua, 'docs', `tinysky-alt-${name}.md`), 'utf8');
  const builder = read(join(src, 'tinysky_alt/create_documentation.js'), 'utf8');
  const target = { darwin: 'mac', linux: 'linux', win32: 'windows' }[platform];
  // 26.1212 names the no-CUA target "no_cua" in core/TinySkyTarget.js (and its docs files after it). Bundles without
  // that file (26.1111, 26.1117) use "no-cua". A present file without the name is an unknown layout.
  const targets = readIfPresent(read, join(src, 'core/TinySkyTarget.js'));
  const noCua = targets ? /\bNO_CUA:"([a-z_-]+)"/.exec(targets)?.[1] : 'no-cua';
  if (!noCua) throw Error('Unknown engine target format');
  let coreNames;
  // The newer emitter passes computer.target (or the no-CUA target) to read_core.
  // Select from that version's actual reader, never fall back on a missing file.
  // The minifier renames the two variables between releases (26.1111: n(`${t}-${i}`); 26.1117: e(`${i}-${o}`); 26.1212: o(`${u}-${i}`)).
  if (/\b[A-Za-z_$]\(`\$\{[A-Za-z_$]\}-\$\{[A-Za-z_$]\}`\)/.test(builder) && target) coreNames = [`core-cua-repl-${target}`, `core-cua-repl-${noCua}`, `core-node-repl-${target}`, `core-node-repl-${noCua}`];
  else if (builder.includes('const i=yield n(t);')) coreNames = ['core-cua-repl', 'core-node-repl'];
  else throw Error('Unknown engine core documentation format');
  const cores = coreNames.map(doc), policy = doc('confirmations');
  const audio = doc('audio'), other = doc('other-browser-apis');
  // 26.1212's builder adds a CAPTCHA addendum after the policy for the codex and tpp product SKUs and for a turn with
  // no SKU (sleight sends none): [policy, header, rule, dot policy].filter(Boolean).join("\n\n"). Its two literals are
  // read from the builder. The dot policy comes only from a dot_cua_confirmation_policy key in
  // CUA_REPL_CONFIRMATION_POLICY_CONFIG, which no shipped config sets, so a text carrying one fails closed.
  const policies = [policy];
  if (builder.includes('Confirmation policy addendum')) {
    const addendum = /\[[A-Za-z_$],("(?:\\.|[^"\\])*"),("(?:\\.|[^"\\])*"),[A-Za-z_$]\("dot_cua_confirmation_policy"\)\]\.filter\(Boolean\)\.join\("\\n\\n"\)/.exec(builder);
    const parts = addendum && [JSON.parse(addendum[1]), JSON.parse(addendum[2])];
    if (!parts?.[0].startsWith('## Confirmation policy addendum\n') || !parts[1]) throw Error('Unknown engine confirmation addendum format');
    policies.push([policy, ...parts].join('\n\n'));
  }
  // 26.1212's emitter appends the browser-windows document to a browser's documentation with a blank line.
  const emitter = readIfPresent(read, join(src, 'tinysky_alt/create_bootstrap_emitter.js'));
  const windows = emitter.includes('.read("browser-windows")') ? doc('browser-windows') : undefined;
  if (![...cores, policy, audio, other, ...windows === undefined ? [] : [windows]].every(text => typeof text === 'string' && text.length)) throw Error('Missing engine documentation');
  const texts = [policy, other];
  for (const [index, core] of cores.entries()) for (const base of [core, ...(coreNames[index].startsWith('core-cua-repl') ? policies.map(p => `${core}\n${p}`) : [])]) texts.push(base, `${base}\n${audio}`);
  const browser = loadBrowserDocumentation(modules, read);
  const withWindows = text => browser(text) || windows !== undefined && text.endsWith(`\n\n${windows}`) && browser(text.slice(0, -(windows.length + 2)));
  const windowsLength = windows === undefined ? 0 : windows.length + 2;
  return { texts, coreNames, maxLength: Math.max(...texts.map(t => t.length), other.length + 2 + browser.maxLength + windowsLength) + LENGTH_MARGIN,
    matches: text => withWindows(text) || text.startsWith(other + '\n\n') && withWindows(text.slice(other.length + 2)) };
}

// Browser documentation is rendered from the installed manifest. All prose and API
// declarations come from the bundle. The selected-browser name must be a literal
// shipped name; custom names fail closed. Only the ID slot admits variable data.
function readIfPresent(read, path) {
  try { return read(path, 'utf8'); }
  catch (error) { if (error?.code === 'ENOENT') return ''; throw error; }
}

function loadBrowserDocumentation(modules, read) {
  const root = join(modules, '@oai/browser-desktop');
  // 26.1117 moved the service body into browser-service-core.mjs and left a loader in browser-service.mjs.
  const source = [read(join(root, 'scripts/browser-service.mjs'), 'utf8'), readIfPresent(read, join(root, 'scripts/browser-service-core.mjs'))].join('\n');
  const names = new Set([...source.matchAll(/\b(?:displayName|shortDisplayName):"((?:\\.|[^"\\])*)"/g)].map(m => JSON.parse(`"${m[1]}"`)));
  for (const match of source.matchAll(/\{id:"[A-Za-z0-9_-]+",name:"((?:\\.|[^"\\])*)",type:"(?:iab|extension|cdp|mcpapps)"\}/g)) names.add(JSON.parse(`"${match[1]}"`));
  const selected = /l=\["# Selected Browser",`- Name: \$\{t.name\}`,`- Type: \$\{t.type\}`,`- ID: \$\{t.id\}`,((?:"(?:\\.|[^"\\])*",?){2})\]\.join/.exec(source);
  if (!selected) throw Error('Unknown engine browser documentation format');
  const binding = [...selected[1].matchAll(/"((?:\\.|[^"\\])*)"/g)].map(m => JSON.parse(`"${m[1]}"`)).join('\n');
  const capabilities = new Map([...source.matchAll(/\{id:"([A-Za-z]+)",description:"((?:\\.|[^"\\])*)"\}/g)]
    .map(m => [m[1], JSON.parse(`"${m[2]}"`)]));
  // Each capability's read hint. 26.1212 wraps the read in nodeRepl.write(...); earlier bundles call it bare, and a
  // source without either shape keeps the bare one (a changed hint then fails to match, closed).
  const hints = new Set([...source.matchAll(/Read with \\`(nodeRepl\.write\()?await \(await \$\{[A-Za-z_$][\w$]*\}\.capabilities\.get\("\$\{[A-Za-z_$][\w$]*\}"\)\)\.documentation\(\)(\))?\\`\./g)]
    .filter(m => Boolean(m[1]) === Boolean(m[2])).map(m => m[1] ? 'nodeRepl.write(' : ''));
  if (hints.size > 1) throw Error('Unknown engine browser capability format');
  const [hint = ''] = hints;
  // The lookup list's intro line, read from the source where it is a plain quoted literal (26.1212 wraps the call in
  // nodeRepl.write(...) there too). Without one, the earlier bundles' line.
  const intro = /"# Additional Documentation",(?:'([^'\\\n]*)'|"([^"\\\n]*)")/.exec(source);
  const lookupIntro = intro ? intro[1] ?? intro[2] : 'Use `await agent.documentation.get("<name>")` when you need one of these topics:';
  const readHint = (group, cap) => `Read with \`${hint}await (await ${group}.capabilities.get("${cap}")).documentation()${hint ? ')' : ''}\`.`;
  // 26.1212 compacts the API reference: members indent one space and pass through a fixed regex rewrite, as do types.
  // Only that exact guard and pattern select it; any other source keeps the earlier verbatim rendering.
  const compact = new RegExp(String.raw`\b([A-Za-z_$][\w$]*)\.includes\("\\\\"\)\|\|\1\.includes\("\$\{"\)\|\|\1\.includes\("/\*"\)\?\1:\1\.replace\(` +
    escape(COMPACT_PATTERN) + ',').test(source);
  const directory = join(root, 'environment-docs/codex-app');
  const api = JSON.parse(read(join(directory, 'api.json'), 'utf8'));
  const manifest = JSON.parse(read(join(directory, 'documents.json'), 'utf8'));
  const documents = new Map(manifest.map(entry => [entry.name, read(join(directory, `${entry.name}.md`), 'utf8')]));
  const cache = new Map();
  // Bound every variable part by the installed manifest. Including every guidance
  // entry and capability is an upper bound even when their conditions conflict.
  const guidanceLength = manifest.filter(e => e.mode === 'included' && !['confirmations', 'tab-claiming-chrome', 'tab-mentions-iab'].includes(e.name))
    .reduce((n, e) => n + documents.get(e.name).length + 2, 0);
  const lookupLength = manifest.filter(e => e.mode === 'lookup').reduce((n, e) => n + e.name.length + e.description.length + 8, 0);
  const capabilityLength = [...capabilities].reduce((n, [id, description]) => n + 2 * (id.length * 2 + description.length + 100), 0);
  const maxLength = Math.max(0, ...[...names].map(n => n.length)) + binding.length + guidanceLength + lookupLength + capabilityLength +
    Math.max(...['iab', 'extension', 'cdp', 'mcpapps'].map(type => renderReference(api, type, new Set(), compact).length)) + 512;
  const matches = text => {
    if (typeof text !== 'string' || text.length > maxLength) return false;
    const match = /^# Selected Browser\n- Name: ([^\n]+)\n- Type: (iab|extension|cdp|mcpapps)\n- ID: ([^\n]+)\n/.exec(text);
    if (!match || !names.has(match[1]) || !validBrowserId(match[3])) return false;
    const [, name, type, id] = match;
    const marker = '\n\n# Additional Capabilities\n';
    const start = text.indexOf(marker);
    if (start < 0) return false;
    const end = text.indexOf('\n\n# API Reference\n', start + marker.length);
    if (end < 0) return false;
    const section = text.slice(start + marker.length, end);
    const caps = { browser: [], tab: [] };
    let group;
    for (const line of section.split('\n')) {
      if (line === '## Browser Capabilities') group = 'browser';
      else if (line === '## Tab Capabilities') group = 'tab';
      else if (line.startsWith('- `')) {
        const cap = /^- `([A-Za-z]+)`: /.exec(line)?.[1];
        if (!group || !cap || !capabilities.has(cap) || caps[group].includes(cap)) return false;
        caps[group].push(cap);
      }
    }
    const key = JSON.stringify([name, type, caps]);
    let expected = cache.get(key);
    if (!expected) {
      const disabled = new Set(['Tab.ax']);
      for (const [iface, members] of Object.entries(api.interfaces)) for (const [member, info] of Object.entries(members))
        if (info.unsupportedByDefaultIn?.includes(type)) disabled.add(`${iface}.${member}`);
      const entries = manifest.filter(({ when: w }) => !w ||
        (!w.browserTypes || w.browserTypes.includes(type)) && !w.requiredApiMembers?.some(m => disabled.has(m)) &&
        !w.requiredBrowserCapabilities?.some(c => !caps.browser.includes(c)) &&
        !w.requiredTabCapabilities?.some(c => !caps.tab.includes(c)) && !w.excludedTabCapabilities?.some(c => caps.tab.includes(c)));
      const guidance = entries.filter(e => e.mode === 'included' && !['confirmations', 'tab-claiming-chrome', 'tab-mentions-iab'].includes(e.name));
      const lookup = entries.filter(e => e.mode === 'lookup');
      const capSection = group => [`## ${group === 'browser' ? 'Browser' : 'Tab'} Capabilities`,
        ...(caps[group].length ? caps[group].map(c => `- \`${c}\`: ${capabilities.get(c)}\n  ${readHint(group, c)}`) : ['- None'])].join('\n');
      expected = [`# Selected Browser\n- Name: ${name}\n- Type: ${type}\n- ID: {browser-id}\n${binding}`,
        ...guidance.map(e => documents.get(e.name)),
        ...(lookup.length ? [['# Additional Documentation', lookupIntro,
          ...lookup.map(e => `- \`${e.name}\`: ${e.description}`)].join('\n')] : []),
        ['# Additional Capabilities', capSection('browser'), capSection('tab')].join('\n'), renderReference(api, type, disabled, compact)].join('\n\n');
      // Cache only finite manifest choices, never a caller's text or browser ID.
      if (cache.size < 256) cache.set(key, expected);
    }
    return text === expected.replace('- ID: {browser-id}\n', `- ID: ${id}\n`);
  };
  return Object.assign(matches, { maxLength });
}

function renderReference(api, type, disabled, compact = false) {
  const declarations = (name, members) => Object.entries(members).flatMap(([member, info]) =>
    disabled.has(`${name}.${member}`) || info.documented === false ? [] : info.declarations.filter(d => d.documented !== false && !d.unsupportedByDefaultIn?.includes(type)));
  const used = new Set(), queue = [api.root];
  for (const name of queue) {
    if (used.has(name)) continue;
    const refs = api.interfaces[name] ? declarations(name, api.interfaces[name]).flatMap(d => d.references) : api.types[name]?.references;
    if (!refs) continue;
    used.add(name); for (const ref of refs) if (!used.has(ref)) queue.push(ref);
  }
  const lines = ['# API Reference', '', 'Use this as the supported `agent.browsers.*` surface.', '', '```ts',
    '// Returned by setupBrowserRuntime().', '// browser was selected during bootstrap.'];
  const text = compact ? compacted : t => t;
  for (const [name, members] of Object.entries(api.interfaces)) if (used.has(name)) lines.push(`interface ${name} {`, ...declarations(name, members).map(d => `${compact ? ' ' : '  '}${text(d.text)}`), '}', '');
  for (const [name, info] of Object.entries(api.types)) if (used.has(name)) lines.push(text(info.text), '');
  lines[lines.length - 1] = '```';
  return lines.join('\n').trim() + '\n';
}

export function createDocumentationTrust({ load = loadInstalledDocumentation, onFailure = () => {} } = {}) {
  let token, texts, patterns, matches, maxLength;
  const refresh = () => {
    token = {}; texts = new Set(); patterns = []; matches = undefined; maxLength = 0;
    try {
      const loaded = load();
      texts = new Set(loaded.texts);
      maxLength = loaded.maxLength ?? Math.max(0, ...[...texts, ...(loaded.browserTemplates ?? [])].map(t => t.length)) + LENGTH_MARGIN;
      patterns = (loaded.browserTemplates ?? []).map(template => {
        const parts = template.split('{browser-id}');
        if (parts.length !== 2) throw Error('Invalid browser ID slot');
        return new RegExp(`^${escape(parts[0])}(${BROWSER_ID_SOURCE})${escape(parts[1])}$`);
      });
      matches = loaded.matches;
    } catch {
      texts = new Set(); patterns = []; matches = undefined; maxLength = 0;
      try { onFailure(); } catch { /* Diagnostics must not prevent fail-closed startup. */ }
    }
  };
  refresh();
  const canonical = text => {
    if (typeof text !== 'string' || text.length > maxLength) return false;
    try {
      return texts.has(text) || patterns.some(p => {
        const m = p.exec(text);
        return m?.[0].length === text.length && validBrowserId(m[1]);
      }) || matches?.(text) === true;
    }
    catch { return false; }
  };
  const trusted = item => item?.type === 'text' && item[VALIDATED] === token;
  const mark = item => trusted(item) || item?.type !== 'text' || !canonical(item.text) ? item : { type: 'text', text: item.text, [VALIDATED]: token };
  const split = item => {
    const whole = mark(item);
    if (trusted(whole) || item?.type !== 'text' || typeof item.text !== 'string' || !['## Computer Use', '# Other Browser APIs', '# Computer Use Confirmations Policy', '# Browser Safety', '# API Reference', '# Selected Browser'].some(h => item.text?.startsWith(h + '\n'))) return [whole];
    // Some adapters join a documentation item and an AX state with a newline.
    // Authenticate the complete prefix; the state never inherits its token.
    let boundaries = 0;
    for (const match of item.text.slice(0, maxLength + 8).matchAll(/^Window: /gm)) {
      if (++boundaries > 8 || match.index > maxLength + 2) break;
      const prefix = item.text.slice(0, match.index);
      for (const text of [prefix, prefix.slice(0, -1), prefix.slice(0, -2)]) {
        if (!canonical(text)) continue;
        return [mark({ ...item, text }), { ...item, text: item.text.slice(match.index) }];
      }
    }
    return [item];
  };
  return { refresh, canonical, trusted, mark, split };
}
