import test from 'node:test';
import assert from 'node:assert/strict';
import { armTargets, checkLogins } from './readiness.mjs';
test('all scheduled Claude configs use account admission and their exact binaries', () => {
  const targets = armTargets('/private/tmp/fixture-home');
  assert.equal(new Set(targets.map(row => row.config)).size, 3);
  assert.match(targets[0].config,/sleight-arm\/claude$/);
  assert.match(targets[1].config,/arms\/sleight\/claude-config$/);
  assert.match(targets[2].config,/arms\/sleight-turbo\/claude-config$/);
  assert.match(targets[1].command,/arms\/sleight\/node_modules\/\.bin\/claude$/);
  assert.match(targets[2].command,/arms\/fowlbrowser\/node_modules\/\.bin\/claude$/);
  const called = [];
  const rows = checkLogins(targets, { env:{USER:'fixture',ANTHROPIC_API_KEY:'never-forward',CLAUDE_CONFIG_DIR:'/owner-config'},
    home:'/private/tmp/fixture-home', exists:()=>true, login:({command,env}) => {
      called.push(command); assert.equal(env.ANTHROPIC_API_KEY,undefined);
      assert.notEqual(env.CLAUDE_CONFIG_DIR,'/owner-config');
    } });
  assert.equal(called.length,3); assert.ok(rows.every(row=>row.loggedIn));
});
test('unavailable CLI and failed account login fail closed without exposing child output', () => {
  const rows = checkLogins(armTargets('/private/tmp/fixture-home'), { exists:()=>false, login:()=>assert.fail('must not run') });
  assert.ok(rows.every(row=>!row.loggedIn));
  const failed = checkLogins(armTargets('/private/tmp/fixture-home'), {exists:()=>true,login:()=>{throw Error('private auth detail');}});
  assert.ok(failed.every(row=>!row.loggedIn)); assert.doesNotMatch(JSON.stringify(failed),/private auth detail/);
});
