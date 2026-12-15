import { join } from 'node:path';
import { MODULES_REL } from '../../plugins/sleight/lib/setup.mjs';
import { recordedBrowserRoot, recordedDocPath } from './engine-docs-26-1111.mjs';

// Structure recorded from ChatGPT 26.1212.21740 (@oai/cua 0.2.9), 2026-12-14. Changes from 26.1117:
// - core/TinySkyTarget.js names the no-CUA target "no_cua", so its docs are tinysky-alt-core-*-no_cua.md.
// - create_documentation.js reads `${u}-${i}` and, for the codex and tpp SKUs or no SKU, appends a CAPTCHA addendum
//   to the confirmations policy: [A,"## Confirmation policy addendum\n…","Immediately before…",
//   f("dot_cua_confirmation_policy")].filter(Boolean).join("\n\n").
// - create_bootstrap_emitter.js appends tinysky-alt-browser-windows.md to a browser's docs with a blank line.
// Prose below is test data; the code excerpts keep the shipped shapes.
const src = join(MODULES_REL, '@oai/cua/dist/lib/js/oai_js_cua/src');
export const recorded1212CoreNames = ['core-cua-repl-mac', 'core-cua-repl-no_cua', 'core-node-repl-mac', 'core-node-repl-no_cua'];
export const recorded1212BuilderPath = join(src, 'tinysky_alt/create_documentation.js');
export const recorded1212TargetsPath = join(src, 'core/TinySkyTarget.js');
export const recorded1212EmitterPath = join(src, 'tinysky_alt/create_bootstrap_emitter.js');
export const ADDENDUM_HEADER = '## Confirmation policy addendum\nThe following rules take precedence.';
export const ADDENDUM_RULE = 'Ask before each CAPTCHA.';
export const recorded1212Builder = String.raw`const t=yield o(${'`${u}-${i}`'});if(!c)return t;` +
  String.raw`const A=null!=m?m:yield o("confirmations"),C=null!==(c=null==s?void 0:s.product_sku)&&void 0!==c?c:"codex";` +
  String.raw`if("codex"!==C&&"tpp"!==C)return A;return[A,"## Confirmation policy addendum\nThe following rules take precedence.",` +
  String.raw`"Ask before each CAPTCHA.",f("dot_cua_confirmation_policy")].filter(Boolean).join("\n\n")`;

export function recorded1212Documentation(put, { core = '## Computer Use\nMac core.\n', policy = '# Computer Use Confirmations Policy\nAsk.\n' } = {}) {
  put(recorded1212BuilderPath, recorded1212Builder);
  put(recorded1212TargetsPath, 'const e=Object.freeze({NO_CUA:"no_cua",LINUX:"linux",MAC:"mac",WINDOWS:"windows",WINDOWS_DESKTOP:"windows_desktop"});export{e as TinySkyTarget};');
  put(recorded1212EmitterPath, 'void 0!==o.listWindows)){w=`${w}\\n\\n${yield e.documentation.read("browser-windows")}`}');
  for (const name of recorded1212CoreNames) put(recordedDocPath(name), name === recorded1212CoreNames[0] ? core : `${name}.\n`);
  put(recordedDocPath('confirmations'), policy);
  put(recordedDocPath('audio'), 'Audio.\n');
  put(recordedDocPath('other-browser-apis'), '# Other Browser APIs\nBrowser.\n');
  put(recordedDocPath('browser-windows'), '# Browser Windows\nList windows.\n');
  put(join(recordedBrowserRoot, 'scripts/browser-service.mjs'),
    'displayName:"Google Chrome";l=["# Selected Browser",`- Name: ${t.name}`,`- Type: ${t.type}`,`- ID: ${t.id}`,"Reuse.","Recover."].join');
  put(join(recordedBrowserRoot, 'environment-docs/codex-app/api.json'), '{"root":"Agent","interfaces":{"Agent":{}},"types":{}}');
  put(join(recordedBrowserRoot, 'environment-docs/codex-app/documents.json'), '[{"name":"browser-safety","mode":"included"}]');
  put(join(recordedBrowserRoot, 'environment-docs/codex-app/browser-safety.md'), '# Browser Safety\nKeep tabs.\n');
}
