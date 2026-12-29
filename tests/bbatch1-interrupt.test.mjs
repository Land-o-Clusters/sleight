import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanRunner } from '../plugins/sleight/lib/repl/plan-runner.mjs';

for (const code of ['USER_STOPPED', 'PERSON_TOOK_OVER']) {
  for (const wait of ['expect', 'form', 'verification']) {
    test(code + ' interrupts ' + wait + ' without sending another input', async () => {
      const fault = Object.assign(Error(code), { code, parentSafety: true, delivery: 'not-sent' });
      let interrupted = false;
      const posts = [];
      const run = createPlanRunner({
        read: async () => {
          if (interrupted) throw fault;
          return { text: '1 container Features\n\t2 checkbox Calendar, Value: 0' };
        },
        act: {
          async click(row) { posts.push(row); return { delivery: 'sent-verified' }; },
          async fillBatch(entries) {
            posts.push(entries);
            interrupted = true;
            return { done: true, verified: 1, rows: [{ row: 2, status: 'verified' }] };
          },
        },
        sleep: async () => { interrupted = true; }, write() {},
      });
      const plan = wait === 'expect' ? [{ click: 1, expect: 'Next' }] :
        wait === 'form' ? [{ click: 1 }, { form: [['Why?', 'Sync']] }] :
          [{ form: [['Features', 'Calendar']] }];
      await assert.rejects(run([...plan, { click: 3 }]), error => error === fault);
      assert.deepEqual(posts, wait === 'verification' ? [[[2]]] : [1]);
    });
  }
}
