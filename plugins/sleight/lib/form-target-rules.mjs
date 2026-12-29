// The two re-read lines that Glide's rules word its own way. The engine's rules (no Glide line) keep them.
const rereadRules = [
  '\n  Re-read after autocomplete, field-adding selection or async validation. Use fresh IDs.',
  "\n- End on the action's returned changes. Read missing information: `await app.getAXState()`.",
];

export function formTargetRules(text, env = process.env) {
  const glide = typeof text === 'string' && text.includes('Follow the Glide engine docs and app instructions.');
  if (!glide) return text;
  if (env.SLEIGHT_GLIDE_DECISIONS === '0') return text;
  // Move the Glide-only plan example ahead of the shared single-action advice.
  const plan = text.match(/^- Use `app\.run\([^\n]+(?:\n  [^\n]+)*/m)?.[0];
  if (plan) text = text.replace(plan + '\n', '').replace('## Calls\n', '## Calls\n\n' + plan);
  return text.replace(rereadRules[0], '\n  Use the returned state and choices after autocomplete, new fields or validation.')
    .replace(rereadRules[1], '\n- Use the returned changes or `state.text`. For missing details: `await app.getAXState()`.')
    .replace('Use the checked verbs before primitives:', 'Prefer')
    .replace('After `not done`, read the line and the tree before retrying.', 'For partial results, check which steps ran.');
}
