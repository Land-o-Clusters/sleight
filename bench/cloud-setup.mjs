// Readiness for a fresh, disposable cloud Mac only. Never import credentials
// into installers, Swift helpers, site setup or the MDN precheck.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runOwned } from './preapproved-process.mjs';
import { cloudHost } from './cloud-env.mjs';
import { cloudPermission } from './cloudlive.mjs';
import { compileSwiftHelper } from './swift-cache.mjs';
import { prepareFirefoxQuit } from './fowl/firefox-browser.mjs';
import { cloudSafariHelper } from './fowl/safari-browser.mjs';
import { compileWindowCover } from './fowl/window-cover.mjs';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const version = '161.0.1', app = '/Applications/Firefox.app';
const base = 'https://archive.mozilla.org/pub/firefox/releases/' + version + '/';
const curl = ['-qfsSL', '--proto', '=https', '--connect-timeout', '10', '--retry', '4', '--retry-delay', '3', '--retry-all-errors'];

async function step(cmd, args, timeoutMs, signal) {
  const result = await runOwned(cmd, args, { signal, timeoutMs,
    env: { ...cloudHost(process.env), GIT_TERMINAL_PROMPT: '0' } });
  if (!result.groupClean || result.exit?.code !== 0 || result.timedOut || result.cancelled)
    throw Error('CLOUD_SETUP_FAILED ' + cmd);
  return result.stdout.trim();
}
export async function checkMDN({ signal, run = step } = {}) {
  try {
    await run('/usr/bin/curl', [...curl, '--max-time', '10', '--retry-max-time', '25',
      'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/418', '-o', '/dev/null'], 40000, signal);
  } catch { throw Error('SETUP_MDN_UNAVAILABLE'); }
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function installFirefox(dir, { run = step, signal, digest = sha256, exists = existsSync } = {}) {
  const verify = async path => {
    const info = join(path, 'Contents/Info.plist');
    if (await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', info], 10000, signal) !== version)
      throw Error('CLOUD_FIREFOX_VERSION');
    await run('/usr/bin/lipo', ['-verify_arch', 'arm64', join(path, 'Contents/MacOS/firefox')], 10000, signal);
    await run('/usr/bin/codesign', ['--verify', '--strict', '-R',
      'anchor apple generic and identifier "org.mozilla.firefox" and certificate leaf[subject.OU] = "43AQ936H96"', path], 60000, signal);
  };
  if (exists(app)) return verify(app);
  const image = join(dir, 'Firefox.dmg'), mount = join(dir, 'volume');
  const name = 'mac/en-US/Firefox ' + version + '.dmg';
  const download = [...curl, '--max-time', '180', '--retry-max-time', '360'];
  const sums = await run('/usr/bin/curl', [...download, base + 'SHA256SUMS'], 420000, signal);
  const matches = sums.split('\n').filter(line => line.slice(64).trim().replace(/^\*/, '') === name && /^[a-f0-9]{64}\s/.test(line));
  if (matches.length !== 1) throw Error('CLOUD_FIREFOX_CHECKSUM_MISSING');
  await run('/usr/bin/curl', [...download, base + encodeURI(name), '-o', image], 420000, signal);
  if (await digest(image) !== matches[0].slice(0, 64)) throw Error('CLOUD_FIREFOX_CHECKSUM_MISMATCH');
  await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image], 60000, signal);
  try {
    const source = join(mount, 'Firefox.app');
    await verify(source);
    if (exists(app)) throw Error('CLOUD_FIREFOX_ALREADY_PRESENT');
    await run('/usr/bin/ditto', [source, app], 120000, signal);
    await verify(app);
    await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', app], 30000, signal);
  } finally { await run('/usr/bin/hdiutil', ['detach', mount], 30000); }
}

export const desktopHelper = options => compileSwiftHelper(here('./cloud-desktop.swift'), { timeoutMs: 180000, ...options });
export async function cloudSlotPermission() {
  if (await cloudPermission()) return true;
  return await step(await desktopHelper(), ['--check'], 10000) !== 'ok';
}

async function prepareSites(out, signal) {
  // A dedicated checkout of the fixtures. The third-party runner never
  // receives the key. The shell execs our real gate directly instead.
  for (let attempt = 0; attempt < 3; attempt++) {
    const dir = mkdtempSync(join(out, 'fowl-'));
    const git = (...args) => step('/usr/bin/git', ['-C', dir, ...args], 120000, signal);
    try { await git('clone', '-q', 'https://github.com/argofowl/FowlBrowser', '.'); }
    catch (error) {
      rmSync(dir, { recursive: true, force: true });
      if (signal?.aborted || attempt === 2) throw error;
      continue;
    }
    const dispose = () => rmSync(dir, { recursive: true, force: true });
    try {
      await git('checkout', '-q', '--detach', '6a12d60');
      if (!(await git('rev-parse', 'HEAD')).startsWith('6a12d60')) throw Error('CLOUD_SITE_PIN');
      await git('apply', here('./fowl/viewport-fixture.patch'), here('./fowl/sleight-surface.patch'));
      return { dir, dispose };
    } catch (error) { dispose(); throw error; }
  }
}

export async function setupCloud({ out, signal }) {
  const desktop = await desktopHelper({ signal });
  if (await step(desktop, ['--prepare'], 15000, signal) !== 'ok') throw Error('CLOUD_DESKTOP_UNAVAILABLE');
  const dir = mkdtempSync(join(tmpdir(), 'sleight-firefox-'));
  try { await installFirefox(dir, { signal }); }
  finally {
    // Never recurse into a mount after uncertain detach.
    if (!existsSync(join(dir, 'volume'))) rmSync(dir, { recursive: true, force: true });
  }
  await cloudSafariHelper({ signal });
  await prepareFirefoxQuit({ signal, timeoutMs: 180000 });
  await compileWindowCover();
  return prepareSites(out, signal);
}
