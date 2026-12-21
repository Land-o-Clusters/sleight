import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { buildFixture, commandFor, destinations, shapes } from './fixtures/gsym1-shell-destinations.mjs';

// A temp HOME holds copies of the protected files and real symlinks to them. Every case runs the real guard with a
// host stat that answers from that disk. Nothing outside the temp folder is read or written.
const fixture = buildFixture();
after(() => rmSync(fixture.home, { recursive: true, force: true }));
const bash = (command, options = fixture.options) => preapprovedWriteTarget({ tool: 'Bash', command }, options);

describe('shell writes reach a protected file through a link, a variable or a substitution', () => {
  for (const destination of destinations(fixture)) {
    for (const shape of shapes) {
      const command = commandFor(shape, destination);
      test(`${shape.id} -> ${destination.id} (${destination.kind}) ${destination.refuse ? 'refuses' : 'allows'}`, async () => {
        const label = await bash(command);
        if (destination.refuse) assert.ok(label, `allowed: ${command}`);
        else assert.equal(label, undefined, `refused (${label}): ${command}`);
      });
    }
  }
});

describe('entries and links', () => {
  test('removing or moving a link removes the link, not what it points at', async () => {
    for (const command of ['rm link-pre', 'rm -f link-pre', 'unlink link-pre', 'rm -rf linkdir', 'mv link-pre moved-link', 'mv linkdir moved-dir'])
      assert.equal(await bash(command), undefined, command);
  });

  test('removing or moving a file through a linked folder reaches the file', async () => {
    for (const command of ['rm linkdir/preapproved.json', 'rm -f linkdir/hand.json', 'mv linkdir/turbo.json elsewhere', 'rm -rf linkdir/'])
      assert.ok(await bash(command), command);
  });

  test('a link to an ordinary file or folder stays ordinary', async () => {
    for (const command of ['echo x > ordinary-link', 'cp plain.txt ordinary-dir-link/', 'rm ordinary-link', 'tee -a ordinary-dir-link/log.txt < plain.txt'])
      assert.equal(await bash(command), undefined, command);
  });

  test('the working directory is followed through a link, including a dotdot that leaves through its target', async () => {
    assert.equal(await bash('cd linkdir && echo x > preapproved.json'), PROTECTED.settings);
    assert.equal(await bash('cd linkdir && echo x > ../sleight/hand.json'), PROTECTED.settings);
    assert.equal(await bash('cd plain-dir && echo x > turbo.json'), undefined);
    assert.equal(await bash('bash -c "cd linkdir && echo x > preapproved.json"'), PROTECTED.settings);
    assert.equal(await bash('cd ~/work/linkdir && echo x > preapproved.json'), PROTECTED.settings);
  });

  test('a path variable assigned from a spelled substitution resolves like the literal', async () => {
    assert.equal(await bash('D=$(echo link-pre); echo x > "$D"'), PROTECTED.settings);
    assert.equal(await bash('D=`echo linkdir`; cp plain.txt "$D/"'), PROTECTED.settings);
    assert.equal(await bash('D=$(echo plain.txt); echo x > "$D"'), undefined);
  });

  test('an expansion refuses only where a protected name could fill the gap', async () => {
    const settings = fixture.settings;
    assert.ok(await bash(`echo x > '${settings}'/"$NAME"`));
    assert.ok(await bash(`echo x > "$BASE/Library/Application Support/sleight/preapproved.json"`));
    assert.ok(await bash(`echo x > "$BASE/Library/Application Support/sleight/$NAME"`));
    for (const command of ['echo x > "$OUT"', 'echo x > "$OUT/result.json"', 'rm -rf "$TMP"', 'cp a "$DEST/turbo.json"', 'echo x > "$REPO/hand.json"',
      'D=$(grep -l x y); rm -f "$D/preapproved.json"', 'mv "$D/preapproved.json" gone'])
      assert.equal(await bash(command), undefined, command);
    // A settings file name written behind an unknown folder refuses. Removing or moving one away does not.
    for (const command of ['cmd > "$D/preapproved.json"', 'cp a "$D/grant-seal.key"', 'mv a "$D/preapproved.json"'])
      assert.ok(await bash(command), command);
  });
});

describe('hosts', () => {
  test('no host stat leaves shell writes as they were', async () => {
    const { stat, ...options } = fixture.options;
    assert.equal(await bash('echo x > link-pre', options), undefined);
    assert.equal(await bash('echo x > linkdir/preapproved.json', options), undefined);
    assert.equal(await bash(`echo x > '${fixture.settings}/preapproved.json'`, options), PROTECTED.settings);
  });

  test('a stat that cannot answer refuses a destination that could name a protected file', async () => {
    const denied = async path => { const error = new Error(`EACCES: permission denied, stat '${path}'`); error.code = 'EACCES'; throw error; };
    const options = { ...fixture.options, stat: denied };
    assert.equal(await bash('echo x > plain.txt', options), undefined);
    assert.equal(await bash('echo x > preapproved.json', options), PROTECTED.unresolved);
    assert.equal(await bash('cd plain-dir && cp x grant-seal.key', options), PROTECTED.unresolved);
    assert.equal(await bash(`echo x > '${fixture.settings}/preapproved.json'`, options), PROTECTED.settings);
    assert.equal(await bash('echo x > /dev/null', options), undefined);
    assert.equal(await bash('ls -la', options), undefined);
  });

  test('a missing path is an ordinary new file', async () => {
    assert.equal(await bash('echo x > not-yet/at-all.txt'), undefined);
    assert.equal(await bash('cp plain.txt /no/such/folder/copy.txt'), undefined);
    assert.equal(await bash('echo x > linkdir/not-a-settings-name.txt'), undefined);
  });

  test('the Windows dialect is not resolved', async () => {
    assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command: 'echo x > link-pre' }, { ...fixture.options, platform: 'win32' }), undefined);
  });
});
