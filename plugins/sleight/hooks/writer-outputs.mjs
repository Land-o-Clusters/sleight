// Additional literal destinations covered by the 1.6.4 guard. Only consume
// output options here. Input operands can be protected files being read.
const outputs = {
  sort: ['o', 'output'], shuf: ['o', 'output'], csplit: ['f', 'prefix'],
  curl: ['oDc', 'output', 'output-dir', 'cookie-jar', 'dump-header', 'trace', 'trace-ascii',
    'stderr', 'libcurl', 'etag-save', 'hsts', 'alt-svc', 'ssl-sessions'],
  wget: ['oOaP', 'output-document', 'output-file', 'directory-prefix', 'append-output',
    'save-cookies', 'hsts-file', 'warc-file', 'rejected-log'],
  cp: ['t', 'target-directory'], mv: ['t', 'target-directory'], ln: ['t', 'target-directory'],
  install: ['t', 'target-directory'],
};
const extract = ['C', 'directory', 'cd', 'one-top-level'];
const archive = ['f', 'file'];

function optionPaths(args, [short, ...long]) {
  const paths = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg.startsWith('--')) {
      const key = arg.slice(2).split('=', 1)[0];
      if (key && long.some(name => name.startsWith(key))) paths.push(arg.includes('=') ? arg.slice(key.length + 3) : args[++i]);
    } else if (arg.startsWith('-')) {
      for (let j = 1; j < arg.length; j++) {
        if (!short.includes(arg[j])) continue;
        paths.push(arg.slice(j + 1) || args[++i]);
        break;
      }
    }
  }
  return paths;
}

export function writerOutputs(name, args) {
  if (Object.hasOwn(outputs, name)) {
    const paths = optionPaths(args, outputs[name]);
    if (name === 'curl') for (const [index, arg] of args.entries()) {
      // Preserve the 1.x remote-name path check without consuming a following --output-dir.
      if (arg === '-O' && !args[index + 1]?.startsWith('-')) paths.push(args[index + 1]);
      for (const match of arg.matchAll(/%output\{(?:>>)?([^}]+)\}/g)) paths.push(match[1]);
    }
    if (name === 'wget') for (const arg of args)
      if (/^(?:logfile|dir_prefix)=/.test(arg)) paths.push(arg.slice(arg.indexOf('=') + 1));
    return paths;
  }
  if (name === 'uniq') {
    const files = [];
    let options = true;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (options && arg === '--') { options = false; continue; }
      if (options && /^-./.test(arg)) {
        if (/^-(?:[fsw]|-(?:skip-[fc]|check-c)[a-z]*)$/.test(arg)) i++;
      } else files.push(arg);
    }
    return files.slice(1, 2);
  }
  if (/^(?:tar|bsdtar)$/.test(name)) {
    if (args.some((a, i) => /^--(?:ext(?:r(?:act)?)?|get)$/.test(a) ||
      (i === 0 || a.startsWith('-')) && /^-?[a-zA-Z]*x[a-zA-Z]*$/.test(a))) return optionPaths(args, extract);
    if (args.some(a => /^-[a-zA-Z]*[cru][a-zA-Z]*$|^--create$/.test(a))) return optionPaths(args, archive);
  }
  if (name === 'unzip' && !args.some(a => /^-[ltZv]/.test(a))) return optionPaths(args, ['d']);
  if (name === '7z' && /^[xe]$/.test(args[0])) return optionPaths(args, ['o']);
  if (name === 'zip') return args.filter(a => !a.startsWith('-')).slice(0, 1);
  if (name === 'pax' && args.includes('-w')) return optionPaths(args, archive);
  if (name === 'split') return args.filter(a => !a.startsWith('-')).slice(1);
  if (/^(?:rmdir|mkdir|mktemp|unlink|trash|shred|link|patch|chown|chgrp|chflags)$/.test(name) ||
      name === 'awk' && args.includes('inplace')) return args.filter(a => !a.startsWith('-'));
  return [];
}
