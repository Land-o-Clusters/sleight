import { setTimeout as sleep } from 'node:timers/promises';
import { boundWebArea, findRows, loading, parseTree } from '../../../plugins/sleight/lib/repl/intent-verbs.mjs';
import { ownsWindow, pages } from './driver-probe.mjs';

// G3 trace-3985 calls 4, 5, 8, 9. Stop on a miss, never replay the
// recovery or change the recorded selector to fit a different display.
const path = [
  ['', 'Mugs', 52, 'link', 'Fjord mug', 1491],
  ['product/fjord', 'Fjord mug', 56, 'button', 'Add to cart', 1514],
  ['cart', 'Your cart', 61, 'link', 'Go to checkout', 1054],
  ['checkout/address', 'Checkout: delivery address', 67, 'button', 'Continue', 1899],
  ['checkout/signin', 'Sign in to continue'],
];
function requireProof(ok, code) {
  if (!ok) throw Object.assign(Error(code), { code });
}

function page({ result, wire }, window, index) {
  const [suffix, heading, number, role, label] = path[index];
  const read = wire.findLast(row => row.answer?.text)?.answer;
  requireProof(!result.isError && ownsWindow(window, result._meta?.['codex/toolSurface']?.window) &&
    !wire.some(row => row.error || row.answer?.personPaused || row.answer?.personTookOver) &&
    read?.truncated === false && !read.incompleteSubtrees?.length && !read.pageLoading &&
    !read.requiresRead && read.reused !== true, 'CART_READ_UNPROVED');
  // Only numbers from the actual display authorize the next literal click.
  const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
  const tree = parseTree(text), area = boundWebArea(tree);
  requireProof(area?.attrs.URL === pages.handoff + suffix && !loading(tree) &&
    tree.rows.filter(row => ['web area', 'HTML content'].includes(row.role)).length === 1, 'CART_PAGE_UNPROVED');
  const rows = tree.rows.filter(row => {
    for (let at = row; at; at = at.parent) if (at === area) return true;
    return false;
  });
  requireProof(findRows({ rows }, { role: 'heading', label: heading }).length === 1, 'CART_HEADING');
  if (number) {
    const matches = findRows({ rows }, { role, label });
    requireProof(matches.length === 1 && matches[0].number === number && !/\bdisabled\b/.test(matches[0].body) &&
      (role !== 'link' || matches[0].attrs.URL === pages.handoff + path[index + 1][0]), 'CART_TARGET');
  }
  return JSON.stringify(rows.map(row => [row.depth - area.depth, row.body]));
}

async function events() {
  const response = await fetch(new URL('../api/log', pages.handoff), { redirect: 'error', signal: AbortSignal.timeout(2000) });
  requireProof(response.ok, 'CART_LOG');
  return (await response.json()).events;
}

export async function replayCart({ js, window, check, sample, delayed, wait = sleep, readLog = events }) {
  const open = await js('if (!(await probeApp.open(' + JSON.stringify(pages.handoff) +
    ')).done) throw Error("CART_OPEN"); await probeApp.getAXState();');
  sample.openMs = open.ms;
  page(open, window, 0);
  for (let i = 0; i < 4; i++) {
    const [, , number, , , gap] = path[i];
    await wait(gap);
    check();
    const cell = await js('await probeApp.click(' + number + '); await probeApp.getAXState();');
    const actions = cell.result.timing?.actions ?? [];
    const action = actions[0];
    const exits = [action?.nativeSettle, ...action?.postReads?.map(row => row.nativeSettle) ?? []].filter(Boolean);
    const clicks = cell.wire.filter(row => row.method === 'click');
    const step = { number, ms: cell.ms, settleMs: action?.settleMs, sendMs: action?.sendMs,
      walks: cell.wire.filter(row => row.method === 'getAXState' && !row.answer?.reused).length,
      exits: exits.map(({ reason, settled, elapsedMs }) => ({ reason, settled, elapsedMs })) };
    sample.steps.push(step);
    requireProof(actions.length === 1 && action.method === 'click' && clicks.length === 1 &&
      ['sent-verified', 'sent-unverified'].includes(clicks[0].answer?.delivery) &&
      exits.length && exits.every(exit => exit.settled === true && exit.digestComplete === true &&
        !exit.pageLoading && ['quiet', 'navigation-ready'].includes(exit.reason) &&
        exit.elapsedMs >= 0 && exit.elapsedMs < exit.capMs), 'CART_UNSETTLED');
    const before = page(cell, window, i + 1);
    if (delayed && i < 2) {
      await wait(5000);
      check();
      const later = await js('await probeApp.getAXState({disableDiffing: true});');
      step.matched = page(later, window, i + 1) === before;
      requireProof(step.matched, 'CART_LATE_CHANGE');
    }
  }
  check();
  const log = await readLog();
  const actions = log.filter(row => row.kind === 'action');
  sample.cart = actions.length === 2 && actions[0].path === '/shop/cart/add' && actions[0].detail === 'fjord' &&
    actions[1].path === '/shop/checkout/address' && actions[1].detail === 'saved';
  sample.signin = log.findLast(row => row.kind === 'view')?.path === '/shop/checkout/signin';
  requireProof(sample.cart && sample.signin, 'CART_SERVER_PROOF');
  sample.ms = sample.steps.reduce((sum, step) => sum + step.ms, 0);
  sample.done = true;
}
