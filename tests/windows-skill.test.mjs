import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { skillRules } from '../plugins/sleight/lib/launch.mjs';

const baseline = JSON.parse(readFileSync(new URL('fixtures/prompt-default.json', import.meta.url)));
test('host-discovered Mac skill has no Windows section', () => {
  const mac = readFileSync(new URL('../plugins/sleight/skills/drive-mac-apps/SKILL.md', import.meta.url), 'utf8');
  const chatgpt = mac.replace(/\n## Glide engine\n[\s\S]*$/, '');
  assert.equal(createHash('sha256').update(chatgpt).digest('hex'), 'f4eede4656df3ac2e09f597e5f82e2d5656aa70553f3b98ea8c674825b39ddd3', 'ChatGPT source includes the gint29 window acquisition line');
  assert.doesNotMatch(mac, /Windows only|Driving Windows|CHORD_NEEDS_FOREGROUND|physical client pixels/);
});

test('Windows rules come from a private skill outside host discovery', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/windows-repl/skills/drive-windows-apps/SKILL.md', import.meta.url), 'utf8');
  assert.equal(skillRules(undefined, {}, 'win32'), source.replace(/^---\n[\s\S]*?\n---\n+/, '').trim());
});

test('Windows rules stay out of every macOS skill variant', () => {
  for (const env of [{}, { SLEIGHT_PROMPT: 'lean' }, { SLEIGHT_SCREENSHOT_READS: '0' }]) {
    const mac = skillRules(undefined, { SLEIGHT_RUNTIME: 'engine', ...env }, 'darwin');
    assert.ok(mac.startsWith(env.SLEIGHT_PROMPT === 'lean' ? '# sleight\n' : '# Driving Mac apps with sleight\n'));
    assert.doesNotMatch(mac, /Windows only|Driving Windows|CHORD_NEEDS_FOREGROUND|physical client pixels/);
  }
  assert.equal(createHash('sha256').update(skillRules(undefined, { SLEIGHT_RUNTIME: 'engine', SLEIGHT_RS: '0' }, 'darwin')).digest('hex'), baseline.skill);
});

test('Windows selects the same bounded skill in default and lean modes', () => {
  const skill = skillRules(undefined, {}, 'win32');
  assert.match(skill, /# Driving Windows apps/);
  assert.match(skill, /windowId: "101"/);
  assert.match(skill, /`paste` sends characters to a focused writable native Edit\/RichEdit control without accessing the clipboard\./);
  assert.match(skill, /Other targets, C0 controls \(including tabs and newlines\) and DEL refuse before input\./);
  assert.match(skill, /`paste` and `typeText` allow at most 4,000 UTF-16 units per call\./);
  assert.match(skill, /`typeText` sends Return for a newline, as on Mac\. `paste` refuses controls\./);
  assert.doesNotMatch(skill, /PASTE_UNCONFIRMED_CLIPBOARD_HELD/);
  assert.match(skill, /App access requires session approval, an input lease/);
  assert.match(skill, /Follow payment, flow and document-scope refusals/);
  assert.match(skill, /Stop on declined approval or lease refusal/);
  assert.match(skill, /Browsers refuse with `BROWSER_TARGET_REFUSED`, by name or HWND\. Browser turbo is unavailable on Windows\./);
  assert.doesNotMatch(skill, /native browser handles must never bypass/);
  assert.doesNotMatch(skill, /will come with|currently refuses with/);
  assert.match(skill, /Protected values are `<redacted>`/);
  assert.doesNotMatch(skill, /super\+shift\+g|app_handoff|open_file|Cmd\+|ChatGPT app's engine/);
  assert.equal(skillRules(undefined, { SLEIGHT_PROMPT: 'lean' }, 'win32'), skill);
  assert.equal(skillRules(undefined, { SLEIGHT_SKILL: 'none' }, 'win32'), undefined);
});
