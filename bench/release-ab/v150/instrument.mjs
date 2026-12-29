// External preload. It changes only the harness's observation boundaries in memory.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const observeURL = new URL('./observe.mjs', import.meta.url).href;
function replace(source, before, after, count = 1) {
  if (source.split(before).length - 1 !== count) throw Error(`Observation boundary changed: ${before.slice(0, 80)}`);
  return source.replaceAll(before, after);
}
export function transform(file, source, config) {
  const header = `import { getObserver as __qlGet } from ${JSON.stringify(observeURL)};\nconst __ql = __qlGet(${JSON.stringify(config)});\n`;
  if (file === 'bench/run.mjs') {
    const legacy = 'mkdirSync(dir, { recursive: true });\n      const ctx';
    const current = 'mkdirSync(dir, { recursive: true, mode: 0o700 });\n        chmodSync(dir, 0o700);\n        const ctx';
    const boundary = source.includes(current) ? current : legacy;
    source = replace(source, boundary, boundary.replace('const ctx', '__ql.startTask(task.id);\n' + (boundary === current ? '        ' : '      ') + 'const ctx'));
    source = replace(source, 'finishRun(results.at(-1));', '__ql.endTask(task.id); finishRun(results.at(-1));', 3);
    source = replace(source, '{ SLEIGHT_TRACE: evidenceDir }', '{ SLEIGHT_TRACE: __ql.traceDirectory(task.id) }');
    source = replace(source, 'traceTiming(evidenceDir)', 'traceTiming(__ql.traceDirectory(task.id))');
    source = replace(source, '{ SLEIGHT_TRACE: dir }', '{ SLEIGHT_TRACE: __ql.traceDirectory(task.id) }');
    source = replace(source, 'traceTiming(dir)', 'traceTiming(__ql.traceDirectory(task.id))');
  } else if (file === 'bench/fowl/real-gate.mjs') {
    source = replace(source, 'export async function runGateAgent(plan,', 'async function unobservedGateAgent(plan,');
    source += `\nexport async function runGateAgent(plan, options) {\n  __ql.startTask(plan.task.name); __ql.tracePlan(plan, plan.task.name);\n  try { return await unobservedGateAgent(plan, options); }\n  finally { __ql.endTask(plan.task.name); }\n}\n`;
  } else if (file === 'bench/fowl/real-gate-setup.mjs') {
    source = replace(source, 'export function realAgentSetup({', 'function unobservedAgentSetup({');
    source += `\nexport function realAgentSetup(options) {\n  const plan = unobservedAgentSetup(options);\n  __ql.tracePlan(plan, options.task.name); return plan;\n}\n`;
  } else throw Error(`Unknown observation boundary: ${file}`);
  // Keep the entry point's shebang first so Node can still parse it.
  if (source.startsWith('#!')) {
    const newline = source.indexOf('\n');
    return source.slice(0, newline + 1) + header + source.slice(newline + 1);
  }
  return header + source;
}
export function browserWrapper(source, root, config) {
  source = replace(source, 'REPO=$(cd "$(dirname "$0")/../.." && pwd)', `REPO=${quote(root)}`);
  source = replace(source, 'node tools/rounds.mjs "$@" --model "$MODEL" &',
    `SLEIGHT_AB_CONFIG=${quote(config)} node --import ${quote(fileURLToPath(import.meta.url))} tools/rounds.mjs "$@" --model "$MODEL" &`);
  return source;
}
if (process.env.SLEIGHT_AB_CONFIG) {
  const config = process.env.SLEIGHT_AB_CONFIG;
  delete process.env.SLEIGHT_AB_CONFIG; // The entry preload keeps its path; children do not inherit it.
  const { root, harnessHashes } = JSON.parse(readFileSync(config, 'utf8'));
  const { createHash } = await import('node:crypto');
  registerHooks({ load(url, context, next) {
    const relative = url.startsWith('file:') ? fileURLToPath(url).slice(root.length + 1) : '';
    if (!url.startsWith(new URL('file://' + root + '/').href) || !Object.hasOwn(harnessHashes, relative)) return next(url, context);
    const loaded = next(url, context), source = String(loaded.source);
    const hash = createHash('sha256').update(source).digest('hex');
    if (hash !== harnessHashes[relative]) throw Error(`Pinned observation harness changed: ${relative}`);
    return { ...loaded, source: transform(relative, source, config) };
  } });
}
