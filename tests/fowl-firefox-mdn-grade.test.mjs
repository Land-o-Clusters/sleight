import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { answerProblems, gradeGateTask } from '../bench/fowl/real-gate-grade.mjs';
import { runRealGate } from '../bench/fowl/real-gate.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

const [falsePass, ...bankPasses] = JSON.parse(readFileSync(new URL('./fixtures/firefox-mdn-grades.json', import.meta.url), 'utf8'));
const runner = {
  gradeOutcome: ({ task, run }) => ({ problems: answerProblems(task, run.result.result) }),
  gradeSite: () => ({ problems: [] }),
};
const input = row => ({
  task: row.task, run: row.run, runner, evidence: row.evidence, start: row.start,
  observed: row.observation.observed, after: row.observation.tabs,
  visits: row.navigation?.urls ?? null,
});

test('gopen4 25.161 s: the recorded 418 answer and open attempt cannot pass with two New Tabs', () => {
  assert.equal(falsePass.wasPassed, true);
  assert.equal(falsePass.wallMs, 25161);
  assert.equal(falsePass.turns, 7);
  const grade = gradeGateTask(input(falsePass));
  assert.equal(grade.ok, false);
  assert.deepEqual(grade.problems, ['no matching MDN page loaded in Firefox during this run']);
});

for (const row of bankPasses) {
  test(`recorded browser load still passes: ${row.id}`, () => {
    assert.equal(row.wasPassed, true);
    const grade = gradeGateTask(input(row));
    assert.equal(grade.ok, true, grade.cell);
  });
}

const directPass = input(bankPasses.at(-1));
const article = Object.values(directPass.after)[0];
const rejected = [
  ['an unobserved inventory', { observed: false }],
  ['a missing inventory', { after: undefined }],
  ['a missing start snapshot', { start: undefined }],
  ['an unchanged page from startup even if the tab key moves', { start: { 'firefox:3:4': article } }],
  ['a previous history entry', { after: { tab: { url: 'about:newtab', title: 'New Tab', initialUrl: article.url } } }],
  ['a URL with no loaded title', { after: { tab: { ...article, title: '' } } }],
  ['an MDN host lookalike', { after: { tab: { ...article, url: article.url.replace('.org', '.org.example.com') } } }],
  ['the wrong MDN document', { after: { tab: { ...article, url: article.url.replace(/418$/, '404') } } }],
  ['an unrelated MDN search', { after: { tab: { url: 'https://developer.mozilla.org/en-US/search?q=css', title: 'Search | MDN' } } }],
];
for (const [label, change] of rejected) {
  test(`Firefox MDN refuses ${label}`, () => {
    const grade = gradeGateTask({ ...directPass, evidence: falsePass.evidence, ...change });
    assert.equal(grade.ok, false);
    assert.deepEqual(grade.problems, ['no matching MDN page loaded in Firefox during this run']);
  });
}

test('loaded MDN still requires the correct answer', () => {
  const wrong = { ...directPass.run, result: { result: 'RESULT: 404' } };
  assert.deepEqual(gradeGateTask({ ...directPass, run: wrong }).problems, ['answer does not match /\\b418\\b/']);
});

test('the Firefox gate supplies its starting and observed tabs to the grader', async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-mdn-grade-')));
  const [row] = await runRealGate({
    args: { surface: 'codex', 'real-browser': 'firefox', out: join(dir, 'out') },
    tasks: [{ ...directPass.task, prompt: 'Check MDN in {browser}.', result: 'the status code' }],
    runner,
    runtime: {
      lockPath: join(dir, 'lock'),
      admit: async () => {},
      startSites: async () => ({ close: async () => {} }),
      launchBrowser: async plan => ({ ...plan, pid: 42, stop: async () => ({ browserClosed: true }) }),
      checkOwner: async () => ({ ok: true }),
      resetBrowser: async () => directPass.start,
      observeBrowser: async () => ({ observed: true, tabs: directPass.after }),
      runAgent: async arm => {
        mkdirSync(arm.dir);
        return { ...directPass.run, evidence: directPass.evidence, groupClean: true, started: 0, finished: 25202 };
      },
    },
  });
  assert.equal(row.outcome.ok, true, row.outcome.cell);
});
