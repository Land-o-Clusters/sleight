// Decode a fixed diagnostic only. Recovery codes and directives never come
// from provider text, as with the focus and identity diagnostic helpers.
export function boundPressErrorStep(error) {
  return error?.message === 'INVALID_PARAMS step=bound-press' ? 'bound-press' : undefined;
}
