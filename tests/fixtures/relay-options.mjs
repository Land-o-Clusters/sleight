// Run in a disposable launcher child. Observe the actual object at the call boundary, including spreads.
import './isolated-launcher-user.mjs';
import { registerHooks } from 'node:module';
import { emptyApprovalStorage } from './preapproved-storage.mjs';

registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (!url.endsWith('/lib/relay.mjs')) return loaded;
  return { ...loaded, source: String(loaded.source) + `
    createRelay = new Proxy(createRelay, { apply(fn, self, args) {
      process.stderr.write('relay-options ' + JSON.stringify(Object.keys(args[0])) + '\\n');
      return Reflect.apply(fn, self, args);
    } });` };
} });
const { run } = await import('../../plugins/sleight/lib/launch.mjs');
const owner = await run({ approvalStorage: emptyApprovalStorage, leaseDirectory: process.argv[2],
  sweepClipboard: async () => {}, recoverClipboard: async () => {}, browserFactory: async () => ({}),
  paymentCardFactory: () => ({}), healthHelperFactory: () => ({ close() {} }),
  ownRuntimeOptions: { paymentCardFactory: () => ({ close() {} }), driverOptions: {
    platform: 'darwin', prepare: async () => ({ status: 'unavailable', code: 'NATIVE_HELPERS_UNAVAILABLE' }),
  } } });
await owner?.close?.();
