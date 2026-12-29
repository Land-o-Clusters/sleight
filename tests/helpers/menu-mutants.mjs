import { spawn } from 'node:child_process';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cachedSwiftc } from '../../bench/swift-cache.mjs';
import { replaceOnce } from './replace-once.mjs';

// Compile outside every rejection oracle. The clean driver has no selector.
// Each spawn (including a replacement helper) runs exactly one named variant.
export async function buildMenuReplay(t, root, original, render, mutations) {
  const at = original.lastIndexOf('\ndriverMain()');
  if (at < 1) throw Error('Missing menu replay entry point');
  let source = replaceOnce(original.slice(0, at), 'final class DriverInventory {\n    let fixture: DriverObject?',
    'final class DriverInventory {\n    var fixture: DriverObject?');

  async function compile(name, body) {
    const path = join(root, name + '.swift'), output = join(root, name);
    await writeFile(path, body);
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', output],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    if (built.status !== 0) throw Error(name + ' build failed: ' + (built.error ?? built.stderr));
    t.diagnostic('binary=' + name + ' bytes=' + (await stat(output)).size);
    return output;
  }

  const control = await compile('control', render(source));
  const selectors = new Set();
  let mutants;
  if (mutations.length) {
    for (const [anchor, replacement, count = 1] of mutations) {
      const parts = source.split(anchor);
      if (parts.length !== count + 1) throw Error('Expected ' + count + ' menu mutation anchors: ' + anchor);
      for (const [, name] of replacement.matchAll(/menuMutant [!=]= "(\w+)"/g)) selectors.add(name);
      source = parts.join(replacement);
    }
    mutants = await compile('mutants', 'let menuMutant = CommandLine.arguments[1]\n' + render(source));
  }
  return (nonce, variant = '') => {
    if (variant && !selectors.has(variant))
      throw Error('Unknown menu mutant: ' + variant);
    return spawn(variant ? mutants : control, variant ? [variant] : [], {
      env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'],
    });
  };
}
