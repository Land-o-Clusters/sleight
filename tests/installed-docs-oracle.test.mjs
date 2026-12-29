import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { MODULES_REL } from '../plugins/sleight/lib/setup.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { installedBrowserRenderer } from './helpers/installed-docs.mjs';

// An inert renderer boundary, not a browser or service fixture. The trailing
// import must never enter the VM. The installed bundle has a variable
// after this initializer; the older oracle required a following function.
function bundle(t) {
  const app = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-doc-oracle-')));
  const root = join(app, MODULES_REL, '@oai/browser-desktop');
  const put = (path, value) => {
    const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, value);
  };
  put('scripts/browser-service.mjs', `var counter=1;var row={id:String(counter++)};
var dot={id:"dot",name:"Dot",type:"iab"};
function supported({apiManifest:e,browserInfo:t,disabledMemberIds:r}){return []}
var Renderer=class{constructor(r,t){this.ids=new Set(supported({apiManifest:r,browserInfo:t,disabledMemberIds:new Set()}))}
readBrowser(t){return ["# Selected Browser",t.name].join("\\n")}};
function capabilities(e,t){let r=e==="browser"?browserCaps:tabCaps,n=new Map();return r}c();
var unrelated=1;import service from "never-load-this-service";
function unrelatedTail(){}c();function later(){}`);
  put('environment-docs/codex-app/api.json', '{}');
  put('environment-docs/codex-app/documents.json', '[]');
  return app;
}

async function oracle(renderer, t) {
  const instance = renderer(bundle(t));
  assert.equal(await instance.readBrowser({ name: 'Fixture' }), '# Selected Browser\nFixture');
}

test('installed document oracle stops before unrelated declarations and imports', async t => {
  await oracle(installedBrowserRenderer, t);
  const url = new URL('./helpers/installed-docs.mjs', import.meta.url);
  const original = readFileSync(url, 'utf8');
  const anchor = String.raw`/\}([A-Za-z_$][\w$]*)\(\);/.exec(source.slice(capAt))`;
  assert.equal(original.split(anchor).length, 2);
  const source = original.replace(anchor, String.raw`/\}([A-Za-z_$][\w$]*)\(\);function /.exec(source.slice(capAt))`)
    .replace(/from (['"])(\.[^'"]+)\1/g, (_, q, path) => 'from ' + q + new URL(path, url).href + q);
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  await assert.rejects(oracle(mutant.installedBrowserRenderer, t), { name: 'SyntaxError', message: /Cannot use import/ });
  t.diagnostic('mutant=following-function-only fails the same renderer oracle with SyntaxError');
});
