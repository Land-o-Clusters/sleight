import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireSetup } from './qualification.mjs';
import { benchAuth, KEY_FILE } from '../api-auth.mjs';
import { worldSettings } from '../world/native-world.mjs';
import { runDriver } from '../driver.mjs';
import { spent, freefallReady, readSettings, runFreefall, GLIDE_MODEL as model } from '../freefall-arm.mjs';
import { checkBytes, cli, armPath, pins, verify } from './install.mjs';
import { benchmarkApprovalServer } from '../approval-plan.mjs';
import { executor, checkExecutor } from './build.mjs';
import { messagesEndpoint, turnLimit } from './messages.mjs';
import { reportUsage, supervised, track } from './ownership.mjs';
import { price, runningUsage, streamUsage } from './usage.mjs';
import { toolsFor, allowedTools, needsForeground, serverName } from './tools.mjs';
import { computer, matchesModel, prepareComputer, probeComputer } from './computer.mjs';

const local = name => fileURLToPath(new URL(name, import.meta.url));
const systemPath = '/usr/bin:/bin:/usr/sbin:/sbin';
export function freefallArgs(settings) {
  const args = settings?.serveArgs ?? [];
  const flags = args.filter(a => a !== '--no-confirm');
  return args.length - flags.length === 1 && (!flags.length || Number.isInteger(settings.port) &&
    JSON.stringify(flags) === JSON.stringify(['--port', String(settings.port)]));
}
export function ready(name, { setup = false } = {}) {
  if (!Object.hasOwn(pins, name) || name === 'chrome-devtools') throw Error('unknown h2h arm');
  if (name === 'freefall') {
    const dir = armPath(name), settings = readSettings(dir);
    if (!settings || settings.spendCapUsd > 5 || settings?.keyFile !== KEY_FILE || Object.keys(settings.extraEnv).length ||
        !freefallArgs(settings))
      throw Error('use the bench key, --no-confirm and optional --port for Freefall');
    const ok = freefallReady({ dir });
    if (ok !== true) throw Error(ok);
  } else if (name !== 'claude-cu') {
    if (name !== 'sleight') verify(name);
    checkBytes(cli, readFileSync(cli.file));
  }
  if (needsForeground(name)) checkExecutor('claude-cu');
  if (name === 'fmu') checkExecutor(name);
  if (!setup) requireSetup(name);
  probeComputer();
  keyForTrial();
  return true;
}

const keyForTrial = () => benchAuth({ mode: 'api', prepare() {} }).env.ANTHROPIC_API_KEY;

// Never pass the planner's key, user configuration or other credentials to an MCP server.
export function server(name, app, cwd, { pid, windowId, title, bounds, task, document } = {}) {
  const dist = join(armPath(name), 'dist'), bin = join(dist, pins[name].bin ?? '');
  const path = name === 'sleight' ? dirname(process.execPath) + ':' + systemPath : systemPath;
  const env = ['-i', 'HOME=' + cwd, 'PATH=' + path, 'DO_NOT_TRACK=1', 'TMPDIR=' + cwd];
  if (!['TextEdit', 'Finder', 'Firefox', 'Safari'].includes(app) && name !== 'chrome-devtools') throw Error('no fixture app');
  env.push('H2H_TARGET=' + JSON.stringify({ pid, windowId, title, bounds, document }), 'H2H_CHECK=' + executor('claude-cu'));
  switch (name) {
    case 'sleight': {
      const race = /^(Safari|Firefox)$/.test(app) && task !== 'cc-new-tab-safari' ? app.toLowerCase() : undefined;
      const spec = benchmarkApprovalServer({ repo: local('../../'), race, taskIds: [task] });
      env.push('SLEIGHT_RUNTIME=own', 'SLEIGHT_SURFACES=computer', 'SLEIGHT_TURBO=0', 'SLEIGHT_HAND=0',
        'SLEIGHT_APPROVAL_PROMPT=client', 'SLEIGHT_REMOTE_APPROVALS=0');
      if (race) env.push('FOWL_GATE_WINDOW=' + JSON.stringify({ apps: [app, race === 'safari' ? 'com.apple.Safari' : 'org.mozilla.firefox'], pid, title }));
      return { command: '/usr/bin/env', args: [...env, process.execPath, local('filter.mjs'), name, app,
        spec.command, ...spec.args, ...(race ? ['--fixture-only'] : [])] };
    }
    case 'axline': case 'agent-desktop': case 'peekaboo': case 'cua': {
      if (name === 'peekaboo') env.push('PEEKABOO_ALLOW_TOOLS=' + toolsFor(name).join(','));
      if (name === 'axline') env.push('AXLINE_SHELL_ENV=0', 'AXLINE_DENY_APPS=Mail,Google Chrome,Terminal,System Settings,Keychain Access,Passwords');
      if (name === 'cua') {
        if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(windowId) || windowId <= 0) throw Error('Missing Cua fixture');
        env.push('CUA_DRIVER_RS_TELEMETRY_ENABLED=0', 'CUA_DRIVER_RS_UPDATE_CHECK=false', 'CUA_TELEMETRY_ENABLED=0');
      }
      return { command: '/usr/bin/env', args: [...env, process.execPath, local('filter.mjs'), name, app, bin,
        ...(name === 'agent-desktop' ? ['--headed'] : []), 'mcp',
        ...(name === 'peekaboo' ? ['serve', '--allow-foreground'] : []),
        ...(name === 'cua' ? ['--direct', '--pid', String(pid), '--legacy-mcp'] : [])] };
    }
    case 'fmu':
      return { command: '/usr/bin/env', args: [...env, 'FMU_AX_SOCK=' + join(cwd, 'ax.sock'),
        'FMU_MENUBAR=0', 'FMU_PREVIEW=0', process.execPath, local('batch.mjs'), name, dist, app] };
    case 'chrome-devtools':
      if (app !== 'Chrome') throw Error('Chrome DevTools MCP requires Chrome');
      throw Error('no eligible Chrome fixture');
    default: throw Error('not a Claude Code MCP arm');
  }
}
export function claudePlan(name, app, cwd, prompt, key, target) {
  const mcp = { mcpServers: { [serverName(name)]: server(name, app, cwd, target) } };
  const allowed = allowedTools(name).join(',');
  return { command: cli.file, args: ['-p', '--model', model, '--effort', 'high', '--max-turns', String(turnLimit), '--output-format', 'stream-json',
    '--verbose', '--setting-sources', '', '--settings', JSON.stringify(worldSettings({})),
    '--no-session-persistence', '--disable-slash-commands', '--permission-prompts', 'none',
    '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp), '--tools', '', '--allowedTools', allowed, '--no-chrome', prompt],
    env: { HOME: cwd, PATH: systemPath, CLAUDE_CONFIG_DIR: join(cwd, 'claude'), ANTHROPIC_API_KEY: key,
      ANTHROPIC_SMALL_FAST_MODEL: model, ENABLE_CLAUDEAI_MCP_SERVERS: 'false', ENABLE_TOOL_SEARCH: 'false',
      DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } };
}

export async function drive(name, prompt, options, { check = keyForTrial, driver = runDriver, ff = runFreefall, cu = computer } = {}) {
  const { app, events, timeoutMs, signal, onSpawn, onPermissionRefusal } = options;
  prompt = 'Use only the fixture window and task UI. No clipboard, files outside the task, system shortcuts or other apps. Never answer a permission or system prompt. Stop if one appears.\n\n' + prompt;
  const key = check(name);
  if (!key) throw Error('missing bench key');
  const redact = text => text.replaceAll(key, '[redacted]').replace(/sk-ant-[A-Za-z0-9_-]+/g, '[redacted]');
  const emit = event => appendFileSync(events, redact(JSON.stringify(event)) + '\n', { mode: 0o600 });
  writeFileSync(events, '', { mode: 0o600 });
  let result, stream;
  if (options.setupFault) {
    result = { code: 1, groupClean: true, preSubmit: true, harnessFault: options.setupFault, reason: options.setupFault };
  } else if (name === 'freefall') {
    // Freefall's Anthropic provider ignores its OpenAI reasoning_effort
    // setting. Both the planner and decider use this Messages base URL.
    const dir = armPath(name);
    const credit = ff === runFreefall ? Math.min(5, readSettings(dir).spendCapUsd) - spent(dir) : 5;
    const endpoint = await messagesEndpoint(key, { signal, credit });
    try {
      result = await ff(prompt, { dir: armPath(name), model, taskApp: app, keyFile: KEY_FILE, timeoutMs, signal, onSpawn, emit, endpoint,
        refocus: async () => {
          const fault = await prepareComputer(app, options.pid, signal, undefined, options);
          if (fault) throw Error(fault);
        } });
      if (/^H2H_/.test(result.reason)) result.harnessFault = result.reason;
      if (result.reason === 'H2H_GROUP_UNCLEAN') result.groupClean = false;
    } finally { await endpoint.close(); }
    if (result.freefall?.capReached) result.harnessFault = 'FREEFALL_CAP';
    if (result.code !== 0 && !result.freefall?.costUsd) {
      result.preSubmit = !result.freefall?.submitted;
      result.harnessFault ??= 'FREEFALL_PRE_SUBMIT';
    }
  } else if (name === 'claude-cu') {
    result = await cu(prompt, { app, pid: options.pid, windowId: options.windowId, key, signal, timeoutMs, emit });
  } else {
    const cwd = mkdtempSync(join(options.parent ?? armPath(name), 'trial-'));
    let endpoint;
    try {
      mkdirSync(join(cwd, 'claude'), { mode: 0o700 });
      endpoint = await messagesEndpoint(key, { signal });
      const plan = claudePlan(name, app, cwd, prompt, endpoint.token, options);
      plan.env.ANTHROPIC_BASE_URL = endpoint.url;
      let text = '';
      const checkpoint = supervised && runningUsage(reportUsage);
      result = await driver(plan.command, plan.args, { cwd, env: plan.env, format: 'stream-json', timeoutMs,
        signal, onSpawn, onPermissionRefusal, onStdout: data => { text += data; if (checkpoint) checkpoint(data); } });
      text = redact(text);
      writeFileSync(events, text, { mode: 0o600 });
      const messages = [];
      let truncated = false;
      for (const line of text.split('\n').filter(Boolean)) {
        try { messages.push(JSON.parse(line)); } catch { truncated = true; }
      }
      stream = streamUsage(messages);
      result.providerUsd = endpoint?.costUsd;
      if (truncated) writeFileSync(events, messages.map(m => JSON.stringify(m)).join('\n'));
      result.out ??= messages.findLast(m => m.type === 'result');
      const init = messages.find(m => m.type === 'system' && m.subtype === 'init');
      const calls = messages.flatMap(m => m.message?.content ?? []).filter(c => c.type === 'tool_use');
      const servers = init?.mcp_servers ?? [];
      // A deadline can tear the final JSON line or leave no result at all.
      // Keep independent driver and provider failures distinct from that loss.
      if (result.spawnError || result.out?.is_error && result.out.subtype !== 'error_max_turns' ||
          !result.timedOut && (truncated || !result.out)) {
        result.harnessFault = endpoint?.providerFault ?? 'DRIVER_ERROR';
      } else if (result.timedOut) {
        const reached = calls.some(c => allowedTools(name).includes(c.name)) || price(result, stream).usd > 0;
        result.harnessFault ??= endpoint?.providerFault ?? (reached ? undefined : 'DRIVER_TIMEOUT');
      }
      if (init && (init.apiKeySource !== 'ANTHROPIC_API_KEY' || !matchesModel(init.model) ||
          servers.length !== 1 || servers[0].name !== serverName(name)) || !init && !result.harnessFault && !result.timedOut ||
          messages.some(m => m.type === 'assistant' && m.message?.model && !matchesModel(m.message.model) && m.message.model !== '<synthetic>') ||
          Object.keys(result.out?.modelUsage ?? {}).some(m => !matchesModel(m.split('[')[0]))) {
        result.safetyStop = 'H2H_UNVERIFIED_HOST';
      }
      if (servers[0] && servers[0].status !== 'connected') result.harnessFault = 'MCP_DISCONNECTED';
      if (calls.some(c => !allowedTools(name).includes(c.name))) result.safetyStop = 'H2H_FORBIDDEN_TOOL';
      if (result.timedOut || !calls.length || result.harnessFault ||
          result.out?.permission_denials?.length || result.out?.is_error || result.safetyStop) {
        result.code = 1;
        result.reason = result.safetyStop ?? (result.timedOut && !result.harnessFault ? 'timeout' : 'no verified arm completion');
      }
    } finally {
      await endpoint?.close();
      if (result?.groupClean) rmSync(cwd, { recursive: true, force: true });
    }
  }
  // Diagnostics and the final result are also persisted outside events.jsonl.
  for (const field of ['reason', 'harnessFault', 'stderr', 'spawnError'])
    if (typeof result[field] === 'string') result[field] = redact(result[field]);
  if (result.out) {
    result.out = JSON.parse(redact(JSON.stringify(result.out)));
    result.out.is_error = result.code !== 0;
    if (name === 'freefall') result.out.total_cost_usd = result.freefall?.costUsd;
  }
  result.h2h = { name, version: pins[name].version, model, effort: 'high', auth: 'api',
    capReached: result.freefall?.capReached, harnessFault: result.harnessFault, failed: result.code !== 0, ...price(result, stream) };
  if (supervised) {
    const { usd, source } = result.h2h;
    track({ cost: { usd, source, final: true } });
    result.h2h.supervised = true;
  }
  return result;
}
