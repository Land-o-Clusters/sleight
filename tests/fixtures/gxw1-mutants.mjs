// Every replacement is applied to production source, with exact anchor checks.
export const nativeMutations = {
  process: ['driverInteger(destination["pid"]) == Int(pid), destination["processStart"] as? String == start', 'true'],
  secure: ['if attrs[kAXRoleAttribute] as? String == "AXSecureTextField" || attrs[kAXSubroleAttribute] as? String == "AXSecureTextField"', 'if false'],
  stop: ['try access.stop();', '/* omitted Stop check */'],
  clipboard: ['try access.clipboard();', '/* omitted count check */'],
};
export function mutate(source, [before, after]) {
  assertAnchor(source, before);
  return before instanceof RegExp ? source.replace(before, after) : source.replaceAll(before, after);
}
function assertAnchor(source, before) {
  if (!(before instanceof RegExp ? before.test(source) : source.includes(before))) throw Error('GXW1 mutation anchor missing: ' + before);
}
