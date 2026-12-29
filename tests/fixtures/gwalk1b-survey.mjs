// gwalk1b: the Firefox survey page as Glide's walk meets it. The page body is gtr2b's recorded read
// (gtr2b-firefox-survey.txt), with its 30 table cells listed under both their row and their column, as gtr2b-alias
// builds them. The browser chrome above the page is gcc1f's recorded read (as3-firefox-survey-p10, rows 2 to 24).
// Every row but the window gets Firefox's two standard actions, AXShowMenu ("show menu") and AXScrollToVisible (no
// description), as gcc1f recorded on 97 of its 112 kept rows.
import { readFileSync } from 'node:fs';
import { recordedFixture } from './mac-driver-recorded-tree.mjs';

const firefoxActions = () => ({ actions: ['AXShowMenu', 'AXScrollToVisible'],
  actionDescriptions: { AXShowMenu: 'show menu', AXScrollToVisible: 'AXScrollToVisible' } });

function locate(root, predicate, at = '7') {
  if (predicate(root)) return [root, at];
  for (const [index, child] of root.children.entries()) {
    const found = locate(child, predicate, at + '/' + index);
    if (found) return found;
  }
}

function each(node, visit) { visit(node); node.children.forEach(child => each(child, visit)); }

export function surveyFixture() {
  const body = readFileSync(new URL('./gtr2b-firefox-survey.txt', import.meta.url), 'utf8');
  const recorded = JSON.parse(readFileSync(new URL('./gcc1f-survey-p10.json', import.meta.url), 'utf8')).tree;
  const data = recordedFixture(body), root = data.trees['7'];
  data.apps[0].id = 'org.mozilla.firefox';
  Object.assign(data.windows[0], { bundleId: 'org.mozilla.firefox', secureInput: false });
  // gcc1f rows 0 to 24: the window, its outer container and the tab and navigation toolbars.
  const chromeText = recorded.slice(0, recorded.findIndex(line => /^\t\t25 /.test(line))).join('\n') + '\n';
  const chrome = recordedFixture(chromeText).trees['7'].children[0].children;
  root.children[0].children.unshift(...chrome);
  each(root, node => { if (node !== root) Object.assign(node, firefoxActions()); });
  root.actions = ['AXRaise']; root.actionDescriptions = { AXRaise: 'raise' };
  const [table, tablePath] = locate(root, node => node.AXRole === 'AXTable');
  const rows = table.children.map((node, i) => [node, tablePath + '/' + i]).filter(([node]) => node.AXRole === 'AXRow');
  const columns = table.children.map((node, i) => [node, tablePath + '/' + i]).filter(([node]) => node.AXRole === 'AXColumn');
  for (const [columnIndex, [column]] of columns.entries()) {
    for (const [row, rowPath] of rows) {
      const cell = row.children[columnIndex];
      column.children.push({ ...cell, children: [], fixturePath: rowPath + '/' + columnIndex,
        AXParent: { pid: 42 }, fixtureParentPath: rowPath });
    }
  }
  data.aliases = rows.length * columns.length;
  return data;
}

// The test build's copy of the helper source: fixture children keep a recorded path, so a cell listed under its row
// and its column is one AX object, and the inventory's fixture can change between reads.
export const surveySourcePatches = [
  ['final class DriverInventory {\n    let fixture: DriverObject?', 'final class DriverInventory {\n    var fixture: DriverObject?'],
  ['path: path + "/\\($0.offset)"', 'path: $0.element["fixturePath"] as? String ?? (path + "/\\($0.offset)")'],
  ['path: node.path.split(separator: "/").dropLast().joined(separator: "/"))',
    'path: node.fake?["fixtureParentPath"] as? String ?? node.path.split(separator: "/").dropLast().joined(separator: "/"))'],
];
