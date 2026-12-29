#!/usr/bin/env node
// Offline re-render of recorded Glide tool results under the GX1-fable 1.1.5 rules, to measure what the model
// would have read. Usage: node scripts/gx1-result-weight.mjs <transcript.jsonl>... [--json]
// A result's characters are counted as the GX1 study counted them: text items joined by one space, each image
// as "[img]". Rules applied, each counted separately:
//   actions   tree lines drop the "show menu" and "AXScrollToVisible" secondary actions (DriverTree.swift)
//   base64    a read's { state, screenshot } object named last no longer prints (repl/cua.mjs lastValue)
//   failure   "sleight: call failed (...)" no longer repeats an error the result already prints (compact-reads.mjs)
//   directive next=read-again no longer says getAXState({ disableDiffing: true }) (mac-driver/errors.mjs)
// The rules read recorded text only. They can't model a later turn the model would have taken differently.
import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';

const UNPRINTED = new Set(['show menu', 'AXScrollToVisible']);
const SUFFIX = /(, | )Secondary Actions: (.*)$/;
export function dropDefaultActions(text) {
  return text.split('\n').map(line => {
    const match = SUFFIX.exec(line);
    if (!match) return line;
    const kept = match[2].split(', ').filter(label => !UNPRINTED.has(label));
    if (kept.length === match[2].split(', ').length) return line;
    return line.slice(0, match.index) + (kept.length ? match[1] + 'Secondary Actions: ' + kept.join(', ') : '');
  }).join('\n');
}
// The worker printed JSON.stringify({ state, screenshot }). Claude Code may cut the item, so the state string is
// read with a scanner rather than JSON.parse.
export function capturedState(text) {
  if (!text.startsWith('{"state":"') || !/"screenshot":|\/9j\/|iVBOR/.test(text)) return undefined;
  let state = '', i = 10;
  for (; i < text.length && text[i] !== '"'; i++) {
    if (text[i] !== '\\') { state += text[i]; continue; }
    const next = text[++i];
    if (next === 'u') { state += String.fromCharCode(parseInt(text.slice(i + 1, i + 5), 16)); i += 4; }
    else state += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[next] ?? next;
  }
  return state;
}
// Only Glide's own refusal lines ("sleight: action 1 click: CODE: ..."), printed on a line of their own.
const FAILURE = /^sleight: call failed \(([^)]*)\): (sleight: (?:action \d+ \w+: )?[A-Z][A-Z_]+: .+?)\.?$/;
export function dropRepeatedFailure(text, others) {
  const lines = [...others, text].flatMap(other => other.split('\n'));
  return text.split('\n').map(line => {
    const match = FAILURE.exec(line);
    if (!match || !lines.some(other => other !== line && other.replace(/\.$/, '') === match[2])) return line;
    return `sleight: call failed (${match[1]}).`;
  }).join('\n');
}
const DIRECTIVE = 'Call app.getAXState({ disableDiffing: true }) and choose a number from that read.';
const dropDirective = text => text.replaceAll(DIRECTIVE, 'Call app.getAXState() and choose a number from that read.');

export function rerender(items, rules = {}) {
  let out = items.map(item => ({ ...item }));
  if (rules.base64) {
    const plain = out.filter(item => item.type === 'text').map(item => item.text);
    out = out.flatMap(item => {
      const state = item.type === 'text' ? capturedState(item.text) : undefined;
      if (state === undefined) return [item];
      // Emitted reads (the default) printed the tree already; an emit: false read prints its state once.
      return plain.some(other => other !== item.text && other.includes(state.slice(0, 2000))) ? [] : [{ type: 'text', text: state }];
    });
  }
  if (rules.actions) out = out.map(item => item.type === 'text' ? { ...item, text: dropDefaultActions(item.text) } : item);
  if (rules.failure) {
    const texts = out.filter(item => item.type === 'text').map(item => item.text);
    out = out.map(item => item.type === 'text' ? { ...item, text: dropRepeatedFailure(item.text, texts.filter(other => other !== item.text)) } : item);
  }
  if (rules.directive) out = out.map(item => item.type === 'text' ? { ...item, text: dropDirective(item.text) } : item);
  return out;
}
const size = items => items.map(item => item.type === 'text' ? item.text : item.type === 'image' ? '[img]' : '').join(' ').length;

export function results(path) {
  const pending = new Map(), rows = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    let event; try { event = JSON.parse(line); } catch { continue; }
    const content = event.message?.content;
    if (!Array.isArray(content)) continue;
    if (event.type === 'assistant') for (const use of content) if (use.type === 'tool_use') {
      const row = { tool: use.name.split('__').at(-1), items: [] }; pending.set(use.id, row); rows.push(row);
    }
    if (event.type === 'user') for (const result of content) if (result.type === 'tool_result' && pending.has(result.tool_use_id)) {
      const items = Array.isArray(result.content) ? result.content : [{ type: 'text', text: String(result.content ?? '') }];
      pending.get(result.tool_use_id).items = items.map(item => item.type === 'text' ? { type: 'text', text: item.text ?? '' } : { type: item.type });
    }
  }
  return rows;
}

const STEPS = [['base64', { base64: true }], ['actions', { base64: true, actions: true }],
  ['failure', { base64: true, actions: true, failure: true }], ['directive', { base64: true, actions: true, failure: true, directive: true }]];
export function measure(paths) {
  const total = { results: 0, before: 0, ...Object.fromEntries(STEPS.map(([name]) => [name, 0])) }, groups = {};
  for (const path of paths) {
    // Slot folders are <group>-<task>-G-r1, and every group name has two parts (as3-safari, cc-haiku, ...).
    const group = basename(dirname(path)).split('-').slice(0, 2).join('-');
    const row = groups[group] ??= { results: 0, before: 0, ...Object.fromEntries(STEPS.map(([name]) => [name, 0])) };
    for (const { items } of results(path)) {
      const before = size(items);
      for (const target of [total, row]) { target.results++; target.before += before; }
      for (const [name, rules] of STEPS) {
        const after = size(rerender(items, rules));
        total[name] += after; row[name] += after;
      }
    }
  }
  return { total, groups };
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  const paths = process.argv.slice(2).filter(arg => arg !== '--json');
  const { total, groups } = measure(paths);
  if (process.argv.includes('--json')) console.log(JSON.stringify({ transcripts: paths.length, total, groups }, null, 2));
  else {
    const fmt = n => (n / 1e6).toFixed(2) + 'M';
    console.log(`${paths.length} transcripts, ${total.results} results`);
    console.log('group'.padEnd(16), 'before', 'base64', '+actions', '+failure', '+directive');
    for (const [name, row] of [...Object.entries(groups).sort(), ['total', total]])
      console.log(name.padEnd(16), ...['before', ...STEPS.map(([step]) => step)].map(key => fmt(row[key]).padStart(8)));
  }
}
