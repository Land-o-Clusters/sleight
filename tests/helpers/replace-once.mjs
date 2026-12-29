// Mutants must fail at the intended seam. A stale or ambiguous seam fails before the mutant runs.
export function replaceOnce(source, anchor, replacement) {
  if (typeof anchor === 'string') {
    const first = source.indexOf(anchor);
    if (!anchor || first < 0 || source.indexOf(anchor, first + 1) >= 0)
      throw Error('Expected exactly one literal mutation anchor');
    return source.slice(0, first) + replacement + source.slice(first + anchor.length);
  }
  const pattern = new RegExp(anchor.source, anchor.flags.replace(/[gy]/g, '') + 'g');
  const matches = source.matchAll(pattern);
  const first = matches.next().value;
  if (!first || first[0].length === 0 || !matches.next().done)
    throw Error('Expected exactly one regex mutation anchor');
  return source.replace(new RegExp(anchor.source, anchor.flags.replace(/[gy]/g, '')), replacement);
}
