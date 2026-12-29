// Both launchers load one skill without importing each other's executable entry point.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formTargetRules } from './form-target-rules.mjs';
import { requestedSubmitRules } from './requested-submit.mjs';
import { screenshotGuidance } from './screenshot-guidance.mjs';
import { selectRuntime } from './runtime-choice.mjs';

const macSkill = fileURLToPath(new URL('../skills/drive-mac-apps/SKILL.md', import.meta.url));
// Keep the Windows source outside the hosts' auto-discovered plugin skills directory.
const windowsSkill = fileURLToPath(new URL('./windows-repl/skills/drive-windows-apps/SKILL.md', import.meta.url));
const glideSection = /\n## Glide engine\n[\s\S]*?(?=\n## |$)/;

function glideRules(text, section) {
  return text
    .replace('Follow engine docs and app instructions.', 'Follow the Glide engine docs and app instructions.')
    // Glide's open verb focuses the address field, checks its text and waits for the page.
    .replace(/- Browser app, new tabs too, one call: `await app\.setValue\(<address bar>, "<url>"\); await app\.pressKey\("Return"\)`\.\n/,
      '- Browser window showing a page: `await app.open("https://...")`.\n')
    .replace(/- `await app\.paste[\s\S]*?(?=- `setValue`)/, '')
    .replace(/- Menus:.*\n/, '')
    .replace(/- Move files with Copy, then menu Move\. Never Cut\/drag\.\n/, '')
    .replace(/- Sign-in\/code:.*?Never request secrets\. /, '- Sign-in/code: stop and tell the user. Never request secrets. ')
    .replace(/ unless user disabled that restriction/, '')
    .replace(/With a connected ChatGPT extension[^\n]*\n/, '')
    .replace(/^- `js` browsers stop and tell the user for sign-in\.\n/gm, '')
    .replace(/The engine masks/, 'The Glide engine masks')
    .replace(/the engine's confirmation policy/, "the Glide engine's confirmation policy")
    .replace(/\n## Browsers\n[\s\S]*?(?=\n## |$)/, '')
    .replace(/\n## sleight's other tools\n[\s\S]*?(?=\nIf `js`)/, '\n' + section.trim() + '\n\n')
    .trim();
}
// The relay defers the Mac Browsers section until a browser result. Windows has its own
// private skill. Missing or unreadable means none, without a cross-platform fallback.
export function skillRules(path, env = process.env, platform = process.platform, exists = existsSync) {
  if (env.SLEIGHT_SKILL === 'none') return undefined;
  path ??= platform === 'win32' ? windowsSkill : macSkill;
  try {
    const glide = platform !== 'win32' && selectRuntime(env, exists) === 'own';
    if (platform !== 'win32' && !glide && env.SLEIGHT_PROMPT === 'lean') path = join(dirname(path instanceof URL ? fileURLToPath(path) : path), 'SKILL.lean.md');
    let text = readFileSync(path, 'utf8').replace(/^---\n[\s\S]*?\n---\n+/, '').trim() || undefined;
    if (platform === 'win32') return text;
    const section = text?.match(glideSection)?.[0];
    text = text?.replace(glideSection, '').trim();
    if (glide && section) text = glideRules(text, section.replace(/- Sign-in\/code:.*\n/, ''));
    text = requestedSubmitRules(screenshotGuidance(formTargetRules(text, env), env.SLEIGHT_SCREENSHOT_READS !== '0'), env);
    return text;
  } catch { return undefined; }
}
