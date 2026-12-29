import { lstatSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseModule, parseScript } from '../../plugins/sleight/vendor/meriyah/dist/meriyah.min.mjs';

export const javascript = /\.[cm]?js$/;
export const testFile = /^(?:tests|bench)\/.*\.test\.[cm]?js$/;

export function gitPaths(root, args) {
  return execFileSync('/usr/bin/git', args, {
    cwd: root, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
  }).split('\0').filter(Boolean);
}

export function sources(root, filter, paths = []) {
  const files = gitPaths(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...paths]);
  return new Map([...new Set(files)].filter(filter).flatMap(file => {
    const path = join(root, file);
    return lstatSync(path, { throwIfNoEntry: false })?.isFile() ? [[file, readFileSync(path, 'utf8')]] : [];
  }));
}

export function parse(source, file) {
  const options = { next: true, ranges: true, loc: true, jsx: true };
  try { return parseModule(source, options); }
  catch (error) {
    try { return parseScript(source, options); }
    catch { throw Error(`${file}:${error.loc?.start?.line ?? 1}: SOURCE_PARSE`, { cause: error }); }
  }
}

export function visit(node, fn, parent) {
  fn(node, parent);
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child.type === 'string') visit(child, fn, node);
    }
  }
}

export const nameOf = node => node?.name ?? node?.value;
export const textOf = node => typeof node?.value === 'string' ? node.value
  : node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : undefined;
