// Run a fixture's runtime constructor on the admission-walk path. Use this for
// fake helpers that provide live changes only when the parent reads a tree.
export function withoutReadReuse(createRuntime) {
  const saved = process.env.SLEIGHT_GLIDE_READ_REUSE;
  process.env.SLEIGHT_GLIDE_READ_REUSE = '0';
  try {
    return createRuntime();
  } finally {
    if (saved === undefined) delete process.env.SLEIGHT_GLIDE_READ_REUSE;
    else process.env.SLEIGHT_GLIDE_READ_REUSE = saved;
  }
}
