// Only initialize, list and call cross the trial's private stdio boundary.
// No prompts, resources, sampling, unsolicited server requests or second pages.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle, coordinate, liveTarget, point } from './target.mjs';
import { checkKey, checkMenu } from './keys.mjs';
import { glide } from './glide.mjs';
import { toolsFor } from './tools.mjs';

const actions = ['press', 'set_value', 'type', 'key', 'find_text', 'scroll', 'wait', 'menu', 'click_at'];
function selectors(args, app, { pid, windowId }) {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      'app' in args && ![app, bundle[app]].includes(args.app) || 'app_target' in args && ![app, 'PID:' + pid].includes(args.app_target) ||
      'pid' in args && args.pid !== pid || 'window_id' in args && ![windowId, 'w-' + windowId].includes(args.window_id) ||
      'windowId' in args && String(args.windowId) !== String(windowId) ||
      'windowNumber' in args && args.windowNumber !== windowId ||
      ['window_index', 'window_title', 'window', 'force', 'root', 'stdin', 'bundle_id', 'display_id', 'screen',
        'output', 'output_path', 'save_path', 'file', 'files', 'url', 'clipboard', 'paste', 'script', 'command',
        'force_electron_a11y'].some(k => k in args)) throw Error('Target override refused');
}

function chord(args) {
  const keys = args.keys;
  if (keys !== undefined) {
    if ('key' in args || 'modifiers' in args || 'modifier' in args) throw Error('Ambiguous hotkey');
    checkKey(Array.isArray(keys) ? keys.join('+') : String(keys).replaceAll(',', '+'));
  } else {
    const modifiers = args.modifiers ?? args.modifier ?? [];
    if (!Array.isArray(modifiers) || typeof args.key !== 'string') throw Error('Invalid key');
    checkKey([...modifiers, args.key].join('+'));
  }
}

function cua(name, args, app, target, nested = false) {
  selectors(args, app, target);
  const { pid, windowId: window_id } = target;
  if (!pid || !window_id || !toolsFor('cua').includes(name) || 'path' in args && name !== 'invoke_menu')
    throw Error('Invalid Cua call');
  if (args.target) {
    if (args.target.kind !== 'window') throw Error('Window only');
    selectors(args.target, app, target);
    args = { ...args, target: { kind: 'window', pid, window_id } };
  }
  if (['get_guide', 'get_screen_size', 'get_cursor_position', 'parse_visual_regions'].includes(name)) return args;
  if (name === 'list_windows') return { pid };
  if (name === 'run_steps') {
    if (nested || !Array.isArray(args.steps) || !args.steps.length) throw Error('Invalid steps');
    const steps = args.steps.map(step => {
      if (Object.keys(step).some(k => !['tool', 'args'].includes(k))) throw Error('Invalid step');
      return { tool: step.tool, args: cua(step.tool, step.args ?? {}, app, target, true) };
    });
    if (args.observe) args = { ...args, observe: cua('get_window_state', args.observe, app, target, true) };
    args = { ...args, steps };
  } else if ('steps' in args) throw Error('Invalid steps');
  if (name === 'drag' && !['from_x', 'from_y', 'to_x', 'to_y'].every(key => Number.isFinite(args[key])))
    throw Error('Both drag endpoints required');
  if (name === 'get_window_state') args = { tree_format: 'both', ...args };
  if (name === 'press_key' || name === 'hotkey') chord(args);
  if (name === 'invoke_menu') checkMenu(args.path);
  // Cua uses window-local screenshot pixels, never desktop targets.
  for (const prefix of ['', 'from_', 'to_']) {
    const x = args[prefix + 'x'], y = args[prefix + 'y'];
    if (x !== undefined || y !== undefined) point([x, y], target, true);
  }
  return { ...args, pid, window_id };
}

export function filter(arm, app, upstream, client, target = {}) {
  const { pid, windowId } = target;
  let observed = false, snapshot;
  const refs = new Set(), schemas = new Map();
  const observe = { axline: 'observe', peekaboo: 'see', 'agent-desktop': 'desktop_snapshot' }[arm];
  const scope = (name, args) => {
    if (!toolsFor(arm).includes(name)) throw Error('Tool outside the trial catalog');
    selectors(args, app, target);
    if (arm === 'cua') return cua(name, args, app, target);
    if (arm === 'sleight') return glide(name, args, { ...target, app, bundle: bundle[app] });
    const reading = name === observe;
    if (arm === 'axline') {
      if (reading || name === 'screenshot') {
        if ('path' in args) throw Error('File output disabled');
        const props = schemas.get(name);
        const field = props?.window_id ? 'window_id' : props?.windowId ? 'windowId' : null;
        return { ...args, ...(reading || props?.app ? { app } : {}), ...(field && windowId && { [field]: windowId }) };
      }
      const { then = [], ...first } = args;
      if (!Array.isArray(then)) throw Error('Invalid sequence');
      for (const step of [first, ...then]) {
        selectors(step, app, target);
        if (!actions.includes(step.action) || 'then' in step) throw Error('Invalid fixture action');
        if (step.action === 'key') checkKey(step.key);
        if (step.action === 'menu') checkMenu(step.path);
        if (step.action === 'click_at') point([step.x, step.y], target);
        else if ('x' in step || 'y' in step) throw Error('Use click_at');
      }
      if (!observed) throw Error('Observe fixture first');
      return args;
    }
    if (arm === 'peekaboo') {
      if (name === 'sleep') return args;
      if (name === 'menu') {
        const paths = [args.path, args.item, args.menu_path].filter(v => v !== undefined);
        if (args.action !== 'list' || paths.length) {
          if (paths.length !== 1) throw Error('One fixture menu path required');
          checkMenu(paths[0]);
        }
      } else if ('path' in args) throw Error('File output disabled');
      if (reading) {
        if (args.snapshot || args.mode && args.mode !== 'window') throw Error('Read the fixture window');
        return { ...args, include_elements: true, app_target: pid ? 'PID:' + pid : app, ...(windowId && { window_id: windowId }) };
      }
      if (!observed || !snapshot || args.snapshot && args.snapshot !== snapshot) throw Error('Use the current fixture snapshot');
      if (name === 'press' && Array.isArray(args.keys)) {
        if (args.key !== undefined || args.modifiers !== undefined) throw Error('Invalid key sequence');
        args.keys.forEach(checkKey);
      } else if (name === 'press' || name === 'hotkey') chord(args);
      if ('coordinate_space' in args && args.coordinate_space !== 'global_display_points')
        throw Error('Use global display points for the fixture hit test');
      if (['drag', 'swipe'].includes(name)) {
        if (['to_app', 'from_app', 'to_window_id', 'from_window_id', 'modifiers', 'profile', 'path', 'points'].some(k => k in args))
          throw Error('Single fixture gesture required');
        for (const end of ['from', 'to']) {
          const key = end + '_coords';
          if ((key in args) === (end in args)) throw Error('One endpoint required');
          const value = key in args ? args[key] : args[end];
          if (key in args || Array.isArray(value) || coordinate.test(value)) point(value, target);
          else if (!/^[A-Za-z]+\d+$/.test(value)) throw Error('Use snapshot references or fixture points');
        }
        return { ...args, snapshot };
      }
      if (name === 'move') {
        if (['x', 'y', 'to', 'on', 'from', 'points'].some(k => k in args)) throw Error('Use one fixture point');
        point(args.coords, target);
        return args;
      }
      if (['click', 'scroll', 'type'].includes(name)) {
        if (['from', 'to', 'from_coords', 'to_coords', 'x', 'y'].some(k => k in args)) throw Error('Use coords');
        if ('coords' in args) {
          point(args.coords, target);
          if (name === 'type') return { ...args, snapshot };
        }
        for (const [key, value] of Object.entries(args)) if (key !== 'coords' && key !== 'text' && typeof value === 'string' && coordinate.test(value))
          throw Error('Use coords');
      }
      const props = schemas.get(name);
      const scoped = { ...args };
      if (!props || props.snapshot) scoped.snapshot = snapshot;
      if (props?.app_target) scoped.app_target = 'PID:' + pid;
      if (props?.app) scoped.app = app;
      if (props?.window_id) scoped.window_id = windowId;
      if (props && !props.snapshot && !props.app_target && !props.app && !props.window_id) {
        // Some releases expose only a foreground key tool. The last snapshot
        // alone cannot prove where the key would land now.
        if (!['press', 'hotkey'].includes(name) || !target.validate) throw Error('Missing fixture targeting');
        point([target.bounds.width / 2, target.bounds.height / 2], target, true);
      }
      return scoped;
    }
    if ('path' in args || 'session' in args) throw Error('File or session override');
    if (['desktop_skills_get', 'desktop_skills_list', 'desktop_version', 'desktop_list_displays'].includes(name)) return args;
    if (args.surface && !['window', 'menu', 'popover', 'sheet', 'menubar'].includes(args.surface)) throw Error('Invalid surface');
    if (name === 'desktop_press') checkKey(args.combo);
    if (['desktop_mouse_move', 'desktop_mouse_wheel', 'desktop_hover', 'desktop_drag', 'desktop_mouse_click'].includes(name)) {
      if (['x', 'y', 'screen_xy', 'to_app', 'from_app', 'to_window_id', 'from_window_id'].some(k => k in args))
        throw Error('Use fixture points or references');
      if (name === 'desktop_drag') {
        for (const end of ['from', 'to']) {
          const xy = end + '_xy';
          if ((end in args) === (xy in args)) throw Error('One endpoint required');
          if (xy in args) point(args[xy], target);
          else if (!refs.has(args[end])) throw Error('Use a fixture ref');
        }
        return args;
      }
      if ('xy' in args) {
        if ('window_xy' in args || 'ref_id' in args) throw Error('Ambiguous point');
        point(args.xy, target);
        return args;
      }
      if (name === 'desktop_mouse_click') point(args.window_xy, target, true);
      else if (name !== 'desktop_hover' || !refs.has(args.ref_id)) throw Error('Use a fixture point or ref');
    }
    if ('ref_id' in args && !refs.has(args.ref_id)) throw Error('Use a fixture ref');
    if (reading || ['desktop_press', 'desktop_list_surfaces', 'desktop_find', 'desktop_wait', 'desktop_screenshot',
      'desktop_mouse_click'].includes(name)) return { ...args, app, ...(windowId && { window_id: 'w-' + windowId }) };
    if (!refs.has(args.ref_id)) throw Error('Use a fixture ref');
    return args;
  };
  const allowed = toolsFor(arm), pending = new Map();
  const send = (id, result) => client({ jsonrpc: '2.0', id, result });
  return {
    request({ id, method, params = {} }) {
      if (method === 'notifications/initialized' && id === undefined)
        return upstream({ jsonrpc: '2.0', method });
      if (id === undefined || pending.has(id)) return;
      if (method === 'ping') return send(id, {});
      if (!['initialize', 'tools/list', 'tools/call'].includes(method))
        return client({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported method' } });
      if (method === 'tools/call') {
        try {
          const args = params.arguments ?? {};
          params = { name: params.name, arguments: scope(params.name, args) };
          if (params.name === observe) observed = false;
        } catch (error) {
          return send(id, { isError: true, content: [{ type: 'text', text: error.message }] });
        }
      }
      if (method === 'initialize') params = { ...params, capabilities: {} };
      if (method === 'tools/list') params = {};
      pending.set(id, { method, name: params.name });
      upstream({ jsonrpc: '2.0', id, method, params });
    },
    response({ id, method, result, error }) {
      // Never leave a server waiting for an interactive client callback.
      if (method && id !== undefined) return upstream({ jsonrpc: '2.0', id,
        error: { code: -32601, message: 'No interactive requests in a fixture' } });
      if (method || !pending.has(id)) return;
      const request = pending.get(id);
      pending.delete(id);
      if (error) return client({ jsonrpc: '2.0', id, error });
      if (request.method === 'initialize') result = { ...result, capabilities: { tools: {} } };
      if (request.method === 'tools/list') {
        result = { tools: result.tools.filter(tool => allowed.includes(tool.name)) };
        for (const tool of result.tools) schemas.set(tool.name, tool.inputSchema?.properties);
      }
      if ((request.name && request.name === observe || arm === 'axline' && request.name === 'screenshot' || ['desktop_find', 'desktop_wait', 'desktop_get'].includes(request.name)) && !result.isError) {
        observed = true;
        if (arm === 'peekaboo') {
          snapshot = result._meta?.snapshot_id ?? result.meta?.snapshot_id ?? result.structuredContent?.snapshot_id;
          if (typeof snapshot !== 'string') snapshot = undefined;
        }
        if (arm === 'agent-desktop') {
          if (request.name === observe) refs.clear();
          for (const ref of JSON.stringify(result).match(/@[a-zA-Z0-9_-]+:e[0-9]+/g) ?? []) refs.add(ref);
        }
      }
      send(id, result);
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [arm, app, bin, ...args] = process.argv.slice(2);
  const fixture = arm === 'sleight' ? { H2H_GLIDE_APP: app, H2H_TARGET: process.env.H2H_TARGET,
    H2H_CHECK: process.env.H2H_CHECK } : {};
  const target = liveTarget(app);
  target.runtimeGuard = arm === 'sleight';
  const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...fixture } });
  const bridge = filter(arm, app, message => child.stdin.write(JSON.stringify(message) + '\n'),
    message => console.log(JSON.stringify(message)), target);
  const input = createInterface({ input: process.stdin });
  input.on('line', line => bridge.request(JSON.parse(line)));
  createInterface({ input: child.stdout }).on('line', line => bridge.response(JSON.parse(line)));
  input.on('close', () => child.stdin.end());
  child.once('exit', code => { process.exitCode = code ?? 1; input.close(); process.stdin.destroy(); });
}
