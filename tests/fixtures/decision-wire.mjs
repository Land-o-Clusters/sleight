// Decode the public grammar independently so assertions still check every field.
export function parseDecision(text) {
  const result = JSON.parse(text);
  if (result.status === 'done' && !Object.hasOwn(result, 'choices')) result.choices = [];
  const inline = result.state?.text?.filter(line => /^\d+ click (?:batch )?(?:link|radio button): /.test(line)) ?? [];
  result.choices = [...result.choices, ...inline].map(line => {
    const [, n, op, batch, role, label] = /^(\d+) (click|choose|setValue|fill)( batch)? ([^:]+): (.*)$/s.exec(line);
    return { n: Number(n), op, batch: !!batch, role, label: ['link', 'radio button'].includes(role) ? label.split('\t')[0] : label };
  }).sort((a, b) => a.n - b.n);
  return result;
}
