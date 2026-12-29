#!/usr/bin/env node
// Read-only weekly inventory. DUE means refresh before a public claim; this never runs an arm.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseModule } from '../plugins/sleight/vendor/meriyah/dist/meriyah.min.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 86400000;
const UNKNOWN = 'unknown';
const nightly = value => /nightly/i.test(value);
const stable = value => /^\d+\.\d+\.\d+$/.test(value);
const versionOf = value => /^(?:cua-driver-rs-|rust-)?v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(value)?.[1];
const dateOf = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
const compare = (a, b) => {
  const x = a.split(/[.+-]/), y = b.split(/[.+-]/);
  for (let i = 0; i < 3; i++) if (+x[i] !== +y[i]) return +x[i] - +y[i];
  const preA = a.split('-')[1]?.split('+')[0], preB = b.split('-')[1]?.split('+')[0];
  if (preA === undefined || preB === undefined) return preA === preB ? 0 : preA === undefined ? 1 : -1;
  const left = preA.split('.'), right = preB.split('.');
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i] === undefined || right[i] === undefined) return left[i] === undefined ? -1 : 1;
    if (left[i] === right[i]) continue;
    const numericA = /^\d+$/.test(left[i]), numericB = /^\d+$/.test(right[i]);
    if (numericA && numericB) return +left[i] - +right[i];
    if (numericA !== numericB) return numericA ? -1 : 1;
    return left[i].localeCompare(right[i]);
  }
  return 0;
};

// Parse data declarations without importing benchmark modules or executing their launch paths.
export function readConstant(source, name) {
  const tree = parseModule(source, { next: true });
  function literal(node) {
    if (node?.type === 'Literal') return node.value;
    if (node?.type === 'ObjectExpression') return Object.fromEntries(node.properties.map(property => {
      if (property.type !== 'Property' || property.computed || property.method || property.shorthand) throw Error(`${name}: expected literal property`);
      return [property.key.name ?? property.key.value, literal(property.value)];
    }));
    if (node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
      && node.callee.object.name === 'Object' && node.callee.property.name === 'freeze' && node.arguments.length === 1)
      return literal(node.arguments[0]);
    throw Error(`${name}: expected literal pin`);
  }
  for (const entry of tree.body) {
    const statement = entry.type === 'ExportNamedDeclaration' ? entry.declaration : entry;
    if (statement?.type === 'VariableDeclaration') for (const declaration of statement.declarations)
      if (declaration.id.name === name) return literal(declaration.init);
  }
  throw Error(`missing ${name}`);
}

export function readPins(root = ROOT) {
  const read = file => readFileSync(join(root, file), 'utf8');
  const nativeFile = 'bench/world/native-arms.mjs', browserFile = 'bench/world/arms/browser.mjs';
  const native = readConstant(read(nativeFile), 'NATIVE_PINS');
  const browser = read(browserFile), pins = readConstant(browser, 'PINS');
  const claude = readConstant(browser, 'CLAUDE_VERSION');
  const cursorFile = 'bench/world/arms/cursor-cu/contract.mjs';
  const fowlFile = 'bench/fowl/rounds.sh', pythonFile = 'bench/world/arms/browser-use/pyproject.toml', freefallFile = 'bench/freefall-arm.mjs';
  const required = (value, name) => { if (!value) throw Error(`missing ${name} pin`); return value; };
  const npmPin = name => required(pins[name]?.match(/@([^@]+)$/)?.[1], name);
  const row = (arm, pin, pinSource, source) => ({ arm, pin: pin || 'unrecorded', pinSource, source });
  const npm = name => ({ kind: 'npm', name });
  return [
    row('cua', required(native.cua?.version, 'cua'), nativeFile, { kind: 'github', repo: 'trycua/cua', prefix: 'cua-driver-rs-v', prereleases: true }),
    row('peekaboo', required(native.peekaboo?.version, 'peekaboo'), nativeFile, npm('@steipete/peekaboo')),
    row('lcu', null, 'no recorded pin; bench/lcu-arm-setup.mjs uses the installed runtime', { kind: 'github', repo: 'amontlabs/lcu', prefix: 'v' }),
    row('claude-code (shared harness)', claude, browserFile, npm('@anthropic-ai/claude-code')),
    row('claude-cu', claude, browserFile, npm('@anthropic-ai/claude-code')),
    row('claude-in-chrome', required(pins['claude-in-chrome'], 'claude-in-chrome'), browserFile, { kind: 'chrome' }),
    row('codex', null, 'no recorded CLI pin', npm('@openai/codex')),
    row('freefall', required(readConstant(read(freefallFile), 'FREEFALL_PIN').version, 'freefall'), freefallFile, { kind: 'github', repo: 'walidboulanouar/freefall', prefix: 'v' }),
    row('fowlbrowser', required(read(fowlFile).match(/^PIN=['"]?([a-f0-9]+)['"]?\s*$/m)?.[1], 'fowlbrowser'), fowlFile, { kind: 'commits', repo: 'argofowl/FowlBrowser' }),
    row('cursor-cu', readConstant(read(cursorFile), 'CURSOR_PIN').version, cursorFile, { kind: 'cursor' }),
    row('playwright-mcp', npmPin('playwright-mcp'), browserFile, npm('@playwright/mcp')),
    row('chrome-devtools-mcp', npmPin('chrome-devtools-mcp'), browserFile, npm('chrome-devtools-mcp')),
    row('browser-use', required(read(pythonFile).match(/"browser-use==([^"]+)"/)?.[1], 'browser-use'), pythonFile, { kind: 'pypi', name: 'browser-use' }),
  ];
}

// The timeout covers response bodies too. Public fallback never reads or forwards a token.
export function createClient({ fetchImpl = globalThis.fetch, run = execFileSync, timeoutMs = 15000 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw Error('timeout must be positive');
  const cache = new Map();
  async function request(url, text = false) {
    if (!cache.has(url)) cache.set(url, (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url, { signal: controller.signal, headers: { Accept: text ? 'application/xml' : 'application/json', 'User-Agent': 'sleight-arm-freshness' } });
        if (!response.ok) throw Error(`HTTP ${response.status}`);
        return await (text ? response.text() : response.json());
      } finally { clearTimeout(timer); }
    })());
    return cache.get(url);
  }
  return {
    json: url => request(url), text: url => request(url, true),
    async github(endpoint) {
      try {
        return JSON.parse(run('gh', ['api', '--hostname', 'github.com', endpoint], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
          timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024 }));
      } catch { return request(`https://api.github.com/${endpoint}`); }
    },
  };
}

function inventory(entries, pin, latest) {
  const unique = [...new Map(entries.map(entry => [entry.version, entry])).values()];
  const pinned = unique.find(entry => entry.version === pin);
  if (!latest) throw Error('no eligible releases');
  return { latest: latest.version, latestDate: dateOf(latest.date), pinDate: dateOf(pinned?.date),
    releasesBehind: pinned ? unique.filter(entry => compare(entry.version, pin) > 0 && compare(entry.version, latest.version) <= 0).length : null };
}

export async function lookup(arm, client) {
  const { source, pin } = arm;
  if (source.kind === 'npm') {
    const data = await client.json(`https://registry.npmjs.org/${encodeURIComponent(source.name)}`);
    const entries = Object.keys(data.versions).filter(stable).map(version => ({ version, date: data.time?.[version] }));
    // Match setup's npm latest channel deliberately, including the shared Claude Code harness.
    const latest = entries.find(entry => entry.version === data['dist-tags']?.latest);
    return inventory(entries, pin, latest);
  }
  if (source.kind === 'pypi') {
    const data = await client.json(`https://pypi.org/pypi/${source.name}/json`);
    const entries = Object.entries(data.releases).filter(([version]) => stable(version)).flatMap(([version, files]) => {
      const dates = files.filter(file => !file.yanked).map(file => dateOf(file.upload_time_iso_8601)).filter(Boolean).sort();
      return dates.length ? [{ version, date: dates[0] }] : [];
    });
    return inventory(entries, pin, entries.find(entry => entry.version === data.info?.version));
  }
  if (source.kind === 'github' || source.kind === 'commits') {
    const entries = [];
    // Bound pagination; never claim an exact count when the pin wasn't reached.
    for (let page = 1; page <= 50; page++) {
      const data = await client.github(`repos/${source.repo}/${source.kind === 'commits' ? 'commits' : 'releases'}?per_page=100&page=${page}`);
      if (!Array.isArray(data)) throw Error('expected GitHub list');
      for (const item of data) {
        if (source.kind === 'commits') entries.push({ version: item.sha, date: item.commit?.committer?.date });
        else if (!item.draft && !nightly(item.tag_name) && item.tag_name?.startsWith(source.prefix) && (source.prereleases || !item.prerelease)) {
          const version = versionOf(item.tag_name);
          if (version && (source.prereleases || stable(version))) entries.push({ version, date: item.published_at });
        }
      }
      const pinned = entries.find(entry => source.kind === 'commits' ? entry.version?.startsWith(pin) : entry.version === pin);
      if (pinned || data.length < 100 || pin === 'unrecorded') {
        if (source.kind === 'commits') {
          if (!entries[0]?.version) throw Error('no commits');
          return { latest: entries[0].version.slice(0, 7), latestDate: dateOf(entries[0].date), pinDate: dateOf(pinned?.date),
            releasesBehind: pinned ? entries.indexOf(pinned) : null };
        }
        entries.sort((a, b) => compare(b.version, a.version));
        return inventory(entries, pin, entries[0]);
      }
    }
    throw Error('pagination limit reached before pin');
  }
  if (source.kind === 'chrome') {
    const xml = await client.text('https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=140.0.0.0&acceptformat=crx3&x=id%3Dfcoeoabgfenejglbffodgkkbkcdhcgfn%26uc');
    const latest = /<updatecheck\b[^>]*\bversion="([\d.]+)"/.exec(xml)?.[1];
    if (!latest) throw Error('extension update has no version');
    return { latest, latestDate: null, pinDate: null, releasesBehind: latest === pin ? 0 : null };
  }
  if (source.kind === 'cursor') {
    const data = await client.json('https://api2.cursor.sh/updates/api/download/stable/darwin-arm64/cursor');
    if (!stable(data.version)) throw Error('Cursor update has no stable version');
    // The vendor endpoint publishes no release date or release history.
    return { latest: data.version, latestDate: null, pinDate: null, releasesBehind: data.version === pin ? 0 : null };
  }
  throw Error(`unsupported source ${source.kind}`);
}

export function freshness({ pin, pinDate, releasesBehind, latest }, now = new Date()) {
  const age = pinDate ? (Number(now) - Date.parse(pinDate)) / DAY : null;
  const ageDays = age !== null && Number.isFinite(age) && age >= 0 ? Math.ceil(age * 1000) / 1000 : null;
  const reasons = [];
  if (pin === 'unrecorded') reasons.push('pin unrecorded');
  if (ageDays !== null && age > 30) reasons.push('pin over 30 days old');
  if (releasesBehind !== null && releasesBehind >= 2) reasons.push(`${releasesBehind} releases behind (limit 2)`);
  if (reasons.length) return { ageDays, status: 'DUE', reason: reasons.join('; ') };
  if (ageDays === null || releasesBehind === null) return { ageDays, status: UNKNOWN,
    reason: [ageDays === null && 'pin date unknown', releasesBehind === null && (stable(latest ?? '') && stable(pin) && compare(latest, pin) > 0 ? 'behind, release count unknown' : 'release history unknown')].filter(Boolean).join('; ') };
  return { ageDays, status: 'not due', reason: 'pin at most 30 days old and fewer than 2 releases behind' };
}

export async function collectRows({ arms = readPins(), client = createClient(), now = new Date() } = {}) {
  if (!Number.isFinite(Number(now))) throw Error('invalid report date');
  const rows = [];
  for (const arm of arms) {
    let release, error;
    try { release = await lookup(arm, client); }
    catch (failure) {
      release = { latest: UNKNOWN, latestDate: null, pinDate: null, releasesBehind: null };
      // Avoid emitting child stderr, credentials, or vendor-controlled error bodies.
      error = /^HTTP \d{3}$/.test(failure.message) ? failure.message : 'release source unavailable or invalid';
    }
    const row = { arm: arm.arm, pin: arm.pin, pinSource: arm.pinSource, ...release, ...freshness({ ...arm, ...release }, now) };
    if (error) row.reason += `; ${error}`;
    rows.push(row);
  }
  return rows;
}

export function formatTable(rows) {
  const columns = ['arm', 'pin', 'pinDate', 'latest', 'latestDate', 'releasesBehind', 'ageDays', 'status', 'reason'];
  const display = [columns, ...rows.map(row => columns.map(key => row[key] ?? UNKNOWN))].map(row => row.map(String));
  const widths = columns.map((_, i) => Math.max(...display.map(row => row[i].length)));
  return display.map(row => row.map((cell, i) => cell.padEnd(widths[i])).join(' | ').trimEnd()).join('\n');
}

export async function main(argv = process.argv.slice(2), options = {}) {
  if (argv.some(arg => arg !== '--json') || argv.length > 1) throw Error('usage: node bench/arms-freshness.mjs [--json]');
  const rows = await collectRows(options);
  return argv.includes('--json') ? JSON.stringify(rows, null, 2) : formatTable(rows);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(await main()); }
  catch (error) { console.error(`arms-freshness: ${error.message}`); process.exitCode = 1; }
}
