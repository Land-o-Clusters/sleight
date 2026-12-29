// A small website editor on 127.0.0.1 for the plain Chrome and Helium runs (chromium1). As in the editors people use, the
// title and the address change while you type and save, the page is an app that swaps its views, the text is a rich text
// box, and the published page opens in a new tab. Each run starts its own server, so every task begins from the same state.
import { createServer } from 'node:http';

export const EDITOR_PORT = 5431;
export const HOURS = { from: 'Open Monday to Friday, 9 to 5.', to: 'Open Monday to Friday, 10 to 6.' };
const REST = 'Dogs are welcome in the shop.';
export const REFERENCE = 'NB-7142';
const esc = value => String(value).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));
const STYLE = '<style>body{font:16px/1.5 system-ui;margin:0 auto;max-width:760px;padding:24px}[contenteditable]{border:1px solid #888;min-height:120px;padding:12px}label{display:block;margin:12px 0}</style>';

const app = base => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Pages · Site editor</title>${STYLE}<main></main><script>
const base = ${JSON.stringify(base)}, main = document.querySelector('main');
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const send = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const get = async () => (await fetch(base + 'api/state')).json();
const go = (path, title) => { history.pushState(null, '', base + path); document.title = title + ' · Site editor'; };
async function list() {
  const state = await get(); go('editor', 'Pages');
  main.replaceChildren(el('h1', { textContent: 'Pages' }), ...state.pages.map(page => el('p', {}, el('button', { textContent: 'Edit ' + page.name, onclick: () => edit(page) }))),
    el('h1', { textContent: 'Drafts' }), ...state.drafts.map(draft => el('p', {}, el('button', { textContent: 'Edit draft ' + draft.name, onclick: () => post(draft) }))));
}
function edit(page) {
  go('editor/' + page.slug + '?rev=' + page.rev, page.name);
  const text = el('div', { contentEditable: 'true', role: 'textbox', ariaLabel: 'Page text', ariaMultiLine: 'true' }, ...page.text.map(line => el('p', { textContent: line })));
  const status = el('p', { role: 'status', textContent: 'Revision ' + page.rev });
  text.oninput = () => { document.title = '• ' + page.name + ' (unsaved) · Site editor'; status.textContent = 'Unsaved changes'; history.replaceState(null, '', '?rev=' + page.rev + '&draft=1'); };
  const save = el('button', { textContent: 'Save page', onclick: async () => {
    const saved = await send('api/save', { slug: page.slug, text: text.innerText });
    page.rev = saved.rev; document.title = page.name + ' · Site editor'; history.replaceState(null, '', '?rev=' + page.rev);
    status.textContent = 'Saved as revision ' + page.rev;
  } });
  main.replaceChildren(el('button', { textContent: 'All pages', onclick: list }), el('h1', { textContent: 'Edit ' + page.name }), text, save, status);
}
function post(draft) {
  go('editor/drafts/' + draft.id, draft.name);
  const slug = el('input', { type: 'text' }), category = el('select', {}, ...['Choose one', 'Events', 'News', 'Recipes'].map(name => el('option', { textContent: name })));
  slug.oninput = () => { document.title = '• ' + (slug.value || draft.name) + ' · Site editor'; };
  const done = el('p', { role: 'status' });
  main.replaceChildren(el('button', { textContent: 'All pages', onclick: list }), el('h1', { textContent: draft.name }), el('label', {}, 'Web address ending ', slug),
    el('label', {}, 'Category ', category), el('button', { textContent: 'Publish', onclick: async () => {
      const result = await send('api/publish', { id: draft.id, slug: slug.value, category: category.value });
      if (!result.ok) { done.textContent = result.error; return; }
      go('editor/published/' + result.slug, 'Published');
      done.replaceChildren('Published. ', el('a', { href: base + 'live/' + result.slug, target: '_blank', textContent: 'View the live page' }));
    } }), done);
}
list();
</script></html>`;

export async function startEditorSite({ port = EDITOR_PORT } = {}) {
  const sites = new Map();
  const site = name => sites.get(name) ?? sites.set(name, { lines: [], live: null,
    pages: [{ slug: 'home', name: 'Home', rev: 12, text: ['Welcome.'] }, { slug: 'about', name: 'About', rev: 47, text: [HOURS.from, REST] }],
    drafts: [{ id: 'd1', name: 'Autumn hours' }, { id: 'd2', name: 'Autumn menu' }] }).get(name);
  const server = createServer(async (request, response) => {
    const send = (status, type, body) => response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
    const json = value => send(200, 'application/json', JSON.stringify(value));
    const [, base, name, path] = /^(\/t\/([a-z-]+)\/)([^?]*)/.exec(request.url) ?? [];
    if (!base) return send(404, 'text/plain', 'Not found');
    const state = site(name);
    if (request.method === 'GET') {
      if (path === 'api/log') return json({ lines: state.lines });
      if (path === 'api/state') return json({ pages: state.pages, drafts: state.drafts });
      if (/^editor(?:\/|$)/.test(path)) return send(200, 'text/html; charset=utf-8', app(base));
      if (state.live && path === 'live/' + state.live) {
        state.lines.push('view live ' + state.live);
        return send(200, 'text/html; charset=utf-8', `<!doctype html><html lang="en"><title>Autumn hours</title>${STYLE}<h1>Autumn hours</h1><p>Reference ${esc(REFERENCE)}</p></html>`);
      }
      return send(404, 'text/plain', 'Not found');
    }
    let body = '';
    for await (const chunk of request) if ((body += chunk).length > 16384) return send(413, 'text/plain', '');
    try { body = JSON.parse(body); } catch { return send(400, 'text/plain', ''); }
    if (path === 'api/save') {
      const page = state.pages.find(row => row.slug === body?.slug);
      if (!page || typeof body.text !== 'string') return send(400, 'text/plain', '');
      const text = body.text.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
      page.text = text; page.rev++;
      state.lines.push(`action save ${page.slug} ${page.slug === 'about' && text.join('\n') === [HOURS.to, REST].join('\n') ? 'right' : 'wrong'}`);
      return json({ rev: page.rev });
    }
    if (path === 'api/publish') {
      const slug = String(body?.slug ?? '').trim(), category = String(body?.category ?? ''), draft = state.drafts.find(row => row.id === body?.id);
      if (!draft || !/^[a-z0-9-]{1,40}$/.test(slug) || category === 'Choose one') return json({ ok: false, error: 'Fill in both fields.' });
      state.live = slug; state.lines.push(`action publish ${draft.id} ${slug} ${category}`);
      return json({ ok: true, slug });
    }
    return send(404, 'text/plain', 'Not found');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return { port: server.address().port, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}
