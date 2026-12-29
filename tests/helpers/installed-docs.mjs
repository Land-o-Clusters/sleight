// Read and render the real installed bundle offline. Never import its service.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { MODULES_REL } from '../../plugins/sleight/lib/setup.mjs';

export function installedBrowserRenderer(app = process.env.SLEIGHT_CHATGPT_APP || '/Applications/ChatGPT.app') {
  const root = join(app, MODULES_REL, '@oai/browser-desktop');
  // 26.1117 moved the service body into browser-service-core.mjs and left a loader in browser-service.mjs.
  const core = join(root, 'scripts/browser-service-core.mjs');
  const source = readFileSync(existsSync(core) ? core : join(root, 'scripts/browser-service.mjs'), 'utf8');
  // Independent oracle: execute only the installed pure document renderer in an
  // empty VM, with fixture browser metadata and file reads. No service is imported.
  // The 26.1209 minifier chose $7e. Compare the entire identifier literally,
  // including the leading dollar, to the variable initialized to one.
  const counter = /id:String\(([A-Za-z_$][\w$]*)\+\+\)/.exec(source)?.[1];
  const ones = source.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)=1[,;]/g);
  assert.ok(counter && [...ones].some(match => match[1] === counter), 'installed IDs start at 1 and increment');
  assert.match(source, /id:"dot",name:"Dot",type:"iab"/);
  const selectedAt = source.indexOf('"# Selected Browser"');
  const classAt = source.lastIndexOf('var ', selectedAt);
  const className = /var (\w+)=class/.exec(source.slice(classAt))?.[1];
  const classText = source.slice(classAt, selectedAt);
  const support = /new Set\((\w+)\(\{apiManifest:r,browserInfo:t/.exec(classText)?.[1];
  const start = source.indexOf(`function ${support}({apiManifest:e,browserInfo:t,disabledMemberIds:r})`);
  const capAt = source.indexOf('let r=e==="browser"?', selectedAt);
  // Stop before the first initializer call after the capability renderer. Never evaluate the service.
  // The minifier renames it and what follows between releases (c(); d();Pr();xt(); d();Me();mr(); and 26.1212's
  // d();Me();sr();), so the first `}name();` is the edge and that name is stubbed.
  const init = /\}([A-Za-z_$][\w$]*)\(\);/.exec(source.slice(capAt));
  const end = init ? capAt + init.index + 1 : 0;
  const globals = /let r=e==="browser"\?(\w+):(\w+),/.exec(source.slice(capAt));
  assert.ok(start > 0 && start < classAt && capAt > selectedAt && end > capAt && className && globals,
    'installed browser document renderer has an unrecognized shape');
  const infos = new Map([...source.matchAll(/\{id:"([A-Za-z]+)",description:"((?:\\.|[^"\\])*)"\}/g)].map(m => [m[1], JSON.parse(`"${m[2]}"`)]));
  const caps = ids => ids.map(id => ({ id, info: { description: infos.get(id) } }));
  const Renderer = runInNewContext(source.slice(start, end) + `;${className}`, {
    [init?.[1] ?? 'c']() {},
    [globals[1]]: caps(['management', 'visibility', 'viewport']),
    [globals[2]]: caps(['cdp', 'botDetection', 'browserAuth', 'pageAssets', 'webmcp']),
  }, { timeout: 1000 });
  const dir = join(root, 'environment-docs/codex-app');
  const renderer = new Renderer({ apiManifest: JSON.parse(readFileSync(join(dir, 'api.json'), 'utf8')),
    documentManifest: JSON.parse(readFileSync(join(dir, 'documents.json'), 'utf8')),
    disabledMemberIds: new Set(), undocumentedApiMembers: ['Tab.ax'],
    excludedDocumentation: ['confirmations', 'tab-claiming-chrome', 'tab-mentions-iab'],
    readDocumentation: name => readFileSync(join(dir, `${name}.md`), 'utf8') });
  return renderer;
}
