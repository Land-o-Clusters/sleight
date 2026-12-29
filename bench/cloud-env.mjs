// Keep real-gate-setup synchronously loadable by the pinned browser runner.
import { readFileSync } from 'node:fs';
const spec = JSON.parse(readFileSync(new URL('./cloudlive-plan.json', import.meta.url), 'utf8'));

export function cloudHost(host) {
  const env = Object.fromEntries(spec.host.filter(name => host[name] !== undefined).map(name => [name, host[name]]));
  const direct = ['localhost', '127.0.0.1', '::1', '169.254.0.0/16', '10.112.0.1', '.local', ...[host.NO_PROXY, host.no_proxy]
    .flatMap(list => (list ?? '').split(',').map(s => s.trim()).filter(Boolean))];
  env.NO_PROXY = env.no_proxy = [...new Set(direct)].join(',');
  if (Object.values(env).some(value => /sk-ant-/.test(value))) throw Error('Invalid cloud environment');
  return env;
}
