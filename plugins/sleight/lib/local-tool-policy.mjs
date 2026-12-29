import { forbiddenTargetWarning, isForbiddenSettingsWindow, refusalNotice, matchBlockedApp } from './blocked-apps.mjs';
import { protectedAppRefusal, terminalName, terminalSelector, terminalWarning } from './app-policy.mjs';

export const LOCAL_TOOL_ARGUMENT_NOTICE = 'Invalid local tool arguments; follow the advertised inputSchema.';
export const GLIDE_LOCAL_TARGET_NOTICE = /* notice */ 'Glide blocks terminals by default. Only the user can turn them on.';

class FieldRequirement extends Error {}
// Validate the advertised schema before approvals, target lookup or private
// relay augmentation. Description-only schemas (drag endpoints) accept JSON.
export function validateLocalArguments(tool, args) {
  if (!tool?.inputSchema) throw Error(LOCAL_TOOL_ARGUMENT_NOTICE);
  function check(value, schema, path = 'arguments', depth = 0) {
    if (depth > 12) throw Error('Local arguments are too deep');
    const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
    if (!['object', 'array', 'null', 'string', 'boolean', 'number'].includes(type) ||
        type === 'number' && !Number.isFinite(value)) throw Error(`${path} requires JSON`);
    const types = [].concat(schema.type ?? []);
    if (types.length && !types.includes(type) && !(types.includes('integer') && Number.isInteger(value)))
      throw new FieldRequirement(`${path} needs ${types.join(' or ')}`);
    if (schema.enum && !schema.enum.includes(value)) throw Error(`${path} has an unsupported value`);
    if (type === 'object') {
      const properties = schema.properties ?? {};
      for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) throw new FieldRequirement(`${path} needs ${key}`);
      for (const [key, item] of Object.entries(value)) {
        if (schema.additionalProperties === false && !Object.hasOwn(properties, key)) throw Error(`${path} has an unknown field`);
        check(item, properties[key] ?? {}, `${path}.${key}`, depth + 1);
      }
    } else if (type === 'array') {
      if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) throw Error(`${path} has an invalid length`);
      for (const item of value) check(item, schema.items ?? {}, path, depth + 1);
    } else if (type === 'string') {
      if ([...value].length < (schema.minLength ?? 0) || [...value].length > (schema.maxLength ?? Infinity)) throw Error(`${path} has an invalid length`);
    } else if (type === 'number' && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)))
      throw Error(`${path} is out of range`);
  }
  try { check(args, tool.inputSchema); }
  catch (cause) {
    const detail = cause instanceof FieldRequirement ? ` ${cause.message}.` : '';
    throw new Error(LOCAL_TOOL_ARGUMENT_NOTICE + detail, { cause });
  }
}

export function localTargetPolicy(name, args, resolved, allowForbidden = false, { glide = false } = {}) {
  if (name === 'notifications' || name === 'menu_bar' && args.op === 'apps') return {};
  if (glide) {
    const refusal = protectedAppRefusal(resolved?.appId) ?? protectedAppRefusal(args.app);
    if (refusal) return { refusal };
    const terminal = terminalName(resolved?.appId) ?? terminalSelector(args.app) ??
      [matchBlockedApp(args.app), matchBlockedApp(resolved?.app, resolved?.appId)].find(match => match?.terminal)?.name;
    if (!terminal) return {};
    if ((typeof allowForbidden === 'function' ? allowForbidden() : allowForbidden) !== true)
      return { refusal: GLIDE_LOCAL_TARGET_NOTICE };
    return { warning: terminalWarning(terminal) };
  }
  const warning = forbiddenTargetWarning(resolved?.appId) ?? forbiddenTargetWarning(resolved?.app) ?? forbiddenTargetWarning(args.app);
  if (!warning) return {};
  if (allowForbidden !== true) return { refusal: refusalNotice(resolved?.appId || resolved?.app || args.app) };
  const title = args.title ?? args.windowTitle;
  const window = [resolved, { app: args.app, title }, { ...resolved, title }].find(isForbiddenSettingsWindow);
  if (window) return { refusal: `${window.app}'s settings window is refused, so Claude can't change its approval or safety settings. Close it or read another window.` };
  return { warning };
}
