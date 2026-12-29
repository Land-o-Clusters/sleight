// Compile the two local action executors. No invocation of either executable.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { armPath, checkBytes, digest, pins, verify } from './install.mjs';

export const computerSources = ['./Computer.swift', '../../plugins/sleight/lib/mac-driver/native/DriverAppWindow.swift']
  .map(relative => fileURLToPath(new URL(relative, import.meta.url)));
function sourcesFor(name) {
  if (name === 'claude-cu') return computerSources;
  if (name === 'fmu') return [join(armPath(name), 'dist/fmu/native/fmu_ax.swift')];
  throw Error('no executor for ' + name);
}
function sourceBytes(name) {
  return Buffer.concat(sourcesFor(name).map(file => readFileSync(file)));
}
export function executor(name) {
  return join(armPath(name), name === 'fmu' ? 'fmu-ax' : 'computer-' + pins[name].sha256.slice(0, 12));
}
export function checkExecutor(name) {
  const path = executor(name), receipt = JSON.parse(readFileSync(path + '.json'));
  if (receipt.source !== digest(sourceBytes(name)) || receipt.binary !== digest(readFileSync(path)))
    throw Error('H2H_EXECUTOR_CHANGED ' + name);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv[2] === '--typecheck';
  for (const name of process.argv.slice(checkOnly ? 3 : 2)) {
    const sources = sourcesFor(name), out = executor(name);
    if (name === 'claude-cu') checkBytes(pins[name], sourceBytes(name));
    else verify(name);
    if (checkOnly) {
      execFileSync('/usr/bin/swiftc', [...(name === 'claude-cu' ? ['-parse-as-library'] : []), '-typecheck', ...sources],
        { stdio: 'inherit', timeout: 120000, killSignal: 'SIGKILL' });
      continue;
    }
    if (!existsSync(out)) {
      mkdirSync(armPath(name), { mode: 0o700, recursive: true });
      execFileSync('/usr/bin/swiftc', [...(name === 'claude-cu' ? ['-parse-as-library'] : []), '-O', ...sources, '-o', out],
        { stdio: 'inherit', timeout: 240000 });
      writeFileSync(out + '.json', JSON.stringify({ source: digest(sourceBytes(name)), binary: digest(readFileSync(out)) }));
    }
    checkExecutor(name);
    console.log(name, out, digest(readFileSync(out)));
  }
}
