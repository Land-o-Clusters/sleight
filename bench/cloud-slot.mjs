// Only the trusted queue and its two benchmark children handle this credential.
// Never attach it to plans, MCP descriptors, receipts or command arguments.
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudSlotPermission } from './cloud-setup.mjs';
import { cloudHost } from './cloud-env.mjs';
import { eventAudit, recordCost } from './cloudlive.mjs';
import { guardGenericOperation } from './generic-approval.mjs';
import { runOwned } from './preapproved-process.mjs';

export const CLOUD_VERSION = '2.1.352';
export const CLOUD_LIMITS = { maxLoad: 3.5, quietWaitMs: 120000 };
export const CLOUD_CAP = 0.50;
// Each fresh config has one permit. The driver must consume it before
// calling Claude. A missing receipt alone is never proof of zero spend.
const permit = config => join(config, '.sleight-unused');
export function allowCloudCall(config) {
  writeFileSync(permit(config), 'unused', { flag: 'wx', mode: 0o600 });
}
export function unusedCloudCall(config) {
  try { return readFileSync(permit(config), 'utf8') === 'unused'; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}
// Both launch and cancellation must win the same unlink before proceeding.
export function claimCloudCall(config) {
  if (!unusedCloudCall(config)) return false;
  unlinkSync(permit(config));
  return true;
}
export function beginCloudCall(config, key) {
  if (!claimCloudCall(config)) throw Error('CLOUD_CALL_NOT_AUTHORIZED');
  return key;
}
const plugin = fileURLToPath(new URL('../plugins/sleight', import.meta.url));
export function requireCloudKey(host) {
  const key = host.ANTHROPIC_API_KEY;
  if (!/^sk-ant-[A-Za-z0-9_-]+$/.test(key ?? '')) throw Error('ANTHROPIC_API_KEY required');
  return key;
}

export function cloudCLI(bin = 'claude', version = CLOUD_VERSION) {
  if (version !== CLOUD_VERSION || !bin || bin !== 'claude' && !isAbsolute(bin) || /sk-ant-/.test(bin))
    throw Error('Invalid cloud Claude Code pin');
  return { claudeBin: bin, claudeVersion: version };
}

export function takeCloudKey(host) {
  const key = requireCloudKey(host);
  delete host.ANTHROPIC_API_KEY;
  return key;
}

// The queue owns this temporary directory and removes it after collection,
// even if the child was killed. The children never choose a shared login.
export function cloudChild(host, config) {
  return { ...cloudHost(host), ANTHROPIC_API_KEY: requireCloudKey(host),
    CLAUDE_CONFIG_DIR: config, SLEIGHT_RUNTIME: 'own', SLEIGHT_HOLD_RETRIES: '0',
    SLEIGHT_HOLD_WAIT_MAX_MS: '1000', SLEIGHT_REMOTE_APPROVALS: '0', SLEIGHT_NO_HUB: '1',
    SLEIGHT_HAND: '0', SLEIGHT_BENCH_HAND: '0', DISABLE_AUTOUPDATER: '1' };
}

export function cloudAudit(mcpConfig, preflight, abort) {
  return eventAudit({ plugin, mcpConfig, requireVersion: true }, preflight, abort);
}

// Re-read the saved stream before admitting the slot. A partial transcript,
// even with a successful grade, cannot establish spend or credential source.
export function cloudMeter(text) {
  const audit = cloudAudit({ mcpServers: { 'plugin:sleight:computer': {} } }, false, () => {});
  audit.append(Buffer.from(text));
  if (audit.finish().refusal) throw Error('CLOUD_STREAM_UNVERIFIED');
  const out = text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).find(e => e.type === 'result');
  const meter = {};
  recordCost(meter, out);
  if (!Number.isFinite(meter.cost_usd) || !Number.isFinite(meter.reported_cost_usd)) throw Error('CLOUD_COST_UNVERIFIED');
  return meter;
}

export function redactCloud(text) {
  return text.replace(/sk-ant-[\w-]+/g, '[redacted]');
}

export async function cloudBrowserAgent(plan, key, options, run = runOwned, permissionCheck = cloudSlotPermission) {
  const stop = new AbortController();
  const audit = cloudAudit(plan.mcpConfig, false, () => stop.abort());
  const response = await guardGenericOperation(signal => run(plan.command, plan.args, {
    ...options, signal: AbortSignal.any([signal, stop.signal]), onStdout: audit.append,
    env: { ...plan.env, ANTHROPIC_API_KEY: beginCloudCall(plan.env.CLAUDE_CONFIG_DIR, key) },
  }), { signal: options.signal, permissionCheck }).catch(() => {
    // A rejected launcher may include command diagnostics. Never propagate them.
    throw Object.assign(Error('CLOUD_DRIVER_UNCOLLECTED'), { groupClean: false });
  });
  if (response.approvalStop || audit.finish().refusal) {
    throw Object.assign(Error(response.approvalStop ? 'PERMISSION_PROMPT' : 'CLOUD_STREAM_UNVERIFIED'),
      { groupClean: response.groupClean });
  }
  return { ...response, stdout: redactCloud(response.stdout), stderr: '' };
}
