// Private, inert release extraction. No package hooks, app launches, or changes to other arms.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FREEFALL_PIN } from '../freefall-arm.mjs';
import { worldCLI, WORLD_CLAUDE_VERSION } from '../world/native-world.mjs';

export const home = join(homedir(), 'Library/Caches/sleight-bench');
export const digest = data => createHash('sha256').update(data).digest('hex');
const github = (repo, tag, name) => 'https://github.com/' + repo + '/releases/download/' + tag + '/' + name + '.tar.gz';
// The previous extraction included an unused skill alongside the driver.
const legacySkill = { version: '2.2.1',
  url: 'https://codeload.github.com/Nanako0129/computer-use-fast/tar.gz/1fd29438ddf9c60caffb6c80e243283ba6e86716',
  sha256: '9ef573c36106edf71614f629b1bfc817ae5ff33c03589f6ef691e609a7e67a35' };
const wheels = [
  ['faster-mac-use', '1.0.2', '317bf546bca6389481ed3374016a5124699cc280e136691597a4d8f8b804676b'],
  ['playwright', '1.57.0', 'a4a9d65027bce48eeba842408bcc1421502dfd7e41e28d207e94260fa93ca67e'],
  ['pyyaml', '6.0.3', '34d5fcd24b8445fadc33f9cf348c1047101756fd760b4dacb5c3e99755703310'],
  ['greenlet', '3.3.0', '60c2ef0f578afb3c8d92ea07ad327f9a062547137afe91f38408f08aacab667f'],
  ['pyee', '13.0.0', '48195a3cddb3b1515ce0695ed76036b5ccc2ef3a9f963ff9f77aec0139845498'],
  ['typing-extensions', '4.15.0', 'f0fa19c6845758ab08074a0cfa8b7aecb71c999ca73d62883bc25cc018c4e548'],
];
export const pins = {
  sleight: { version: 'Glide-' + JSON.parse(readFileSync(new URL('../../plugins/sleight/.claude-plugin/plugin.json', import.meta.url))).version },
  axline: { version: '0.9.1', url: github('kadaliao/axline', 'v0.9.1', 'axline-v0.9.1-macos-arm64'),
    sha256: '1dd35e6832956df1abfe81b8fc785e7043a877a50222ae84c9cc69144ebb7f31', bin: 'axline' },
  freefall: FREEFALL_PIN,
  'claude-cu': { version: 'computer_toolset_20260801', sha256: '98c398819e49381e999719e13684f6363b4c41ee38d7beca55e70bca0ef41e68' },
  cua: { version: '0.77.0', url: github('trycua/cua', 'cua-driver-rs-v0.77.0', 'cua-driver-rs-0.77.0-darwin-arm64'),
    sha256: 'dab1ffe7aceb198fe2c1b28093c1f29261f7b93dd02a984d0b5ba2b5c3663eac', bin: 'CuaDriver.app/Contents/MacOS/cua-driver' },
  fmu: { version: '1.0.2', sha256: wheels[0][2], wheels, bin: 'fmu/cli.py' },
  peekaboo: { version: '4.9.12', url: github('openclaw/Peekaboo', 'v4.9.12', 'peekaboo-macos-arm64'),
    sha256: '935757d19bc677755aaaeb15a4faa67a3cee3ce2de9c4aed7ffc1886b923f69f', bin: 'peekaboo' },
  'agent-desktop': { version: '1.4.1', url: github('vercel-labs/agent-desktop', 'v1.4.1', 'agent-desktop-v1.4.1-aarch64-apple-darwin'),
    sha256: '2954c39e95c9091092f3a7422be3c996cb272022dcc4e1bbe4ebb2263f61c038', flat: true, bin: 'agent-desktop' },
  'chrome-devtools': { version: '1.16.0', url: 'https://registry.npmjs.org/chrome-devtools-mcp/-/chrome-devtools-mcp-1.16.0.tgz',
    sha512: '0t1cGc7vJ/msIvAqCklLOA7APphfSSkwdzQiO7wYbLXoJD1aswPfiBpR3K271i/5/6Den7seXCnkeXGVO0G1aw==',
    bin: 'out/Default/gen/src/bin/chrome-devtools-mcp.js' },
};
export const cli = { version: WORLD_CLAUDE_VERSION, file: worldCLI(home),
  sha256: '03d66745e3bb69ec727d66023696f3820bc0a00a8a5ba725eb6706d0c67cbe69' };
export const armPath = name => join(home, name === 'freefall' ? 'freefall-arm-0.3.0' : 'h2h-' + name + '-' + pins[name].version);
export function checkBytes(pin, bytes) {
  if (!pin.sha512 && !pin.sha256) throw Error('H2H_DIGEST_UNPINNED');
  if (pin.sha512 ? createHash('sha512').update(bytes).digest('base64') !== pin.sha512 :
      digest(bytes) !== pin.sha256) throw Error('H2H_DIGEST_MISMATCH');
}
async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw Error(url + ' HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}
function inventory(dir, sub = '') {
  const files = [];
  const entries = readdirSync(join(dir, sub), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const { name } = entry;
    const path = join(sub, name), file = join(dir, path);
    if (!realpathSync(file).startsWith(realpathSync(dir) + '/')) throw Error('external link: ' + path);
    if (entry.isDirectory()) files.push(...inventory(dir, path));
    else files.push([path, digest(readFileSync(file))]);
  }
  return files;
}
export function verify(name, dir = armPath(name)) {
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  const expected = name === 'cua' && receipt.pin?.skill ? { ...pins.cua, skill: legacySkill } : pins[name];
  if (JSON.stringify(receipt.pin) !== JSON.stringify(expected) ||
      JSON.stringify(receipt.files) !== JSON.stringify(inventory(join(dir, 'dist')))) throw Error('H2H_INSTALL_CHANGED ' + name);
}
export async function install(name) {
  const pin = pins[name];
  if (!Object.hasOwn(pins, name) || !pin.bin) throw Error('use the separate setup for ' + name);
  const dir = armPath(name);
  if (existsSync(dir)) return verify(name);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = mkdtempSync(join(home, '.h2h-')), dist = join(tmp, 'dist'), archive = join(tmp, 'asset');
  try {
    mkdirSync(dist);
    if (pin.wheels) {
      for (const [pkg, version, sha256] of wheels) {
        const meta = JSON.parse(await download('https://pypi.org/pypi/' + pkg + '/' + version + '/json'));
        const wheel = meta.urls.find(item => item.digests.sha256 === sha256 && item.filename.endsWith('.whl'));
        if (!wheel?.url.startsWith('https://files.pythonhosted.org/')) throw Error('missing pinned wheel ' + pkg);
        const bytes = await download(wheel.url);
        checkBytes({ sha256 }, bytes);
        writeFileSync(archive, bytes);
        execFileSync('/usr/bin/ditto', ['-x', '-k', archive, dist]);
      }
    } else {
      const asset = pin;
      const bytes = await download(asset.url);
      checkBytes(asset, bytes);
      writeFileSync(archive, bytes);
      execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', dist, ...(asset.flat ? [] : ['--strip-components=1'])]);
    }
    rmSync(archive);
    const files = inventory(dist);
    if (!files.some(([file]) => file === pin.bin)) throw Error('missing ' + pin.bin);
    writeFileSync(join(tmp, 'receipt.json'), JSON.stringify({ pin, files }));
    renameSync(tmp, dir);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const name of process.argv.slice(2)) {
    await install(name);
    verify(name);
    console.log(name, pins[name].version, armPath(name), 'verified');
  }
}
