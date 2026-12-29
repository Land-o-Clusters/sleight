const readMethods = new Set(['getState', 'listApps', 'listWindows', 'personState', 'getApp', 'getAXState',
  'getScreenshot', 'getAXStateAndScreenshot']);

// Loading the reader leaves engine-only startup independent of the native transport.
export function createMacDriverReader() {
  let client;
  return Object.freeze({
    async request(method, params) {
      if (!readMethods.has(method) || params?.launch === true)
        throw Object.assign(Error('MAC_SAFETY_UNAVAILABLE'),
          { code: 'MAC_SAFETY_UNAVAILABLE', delivery: 'not-sent', retry: 'safe' });
      client ??= import('../driver-client.mjs').then(({ createMacDriverClient }) => createMacDriverClient());
      return (await client).request(method, method === 'getApp' ? { ...params, launch: false } : params);
    },
    async restart() { if (client) await (await client).restart(); },
    async close() { if (client) await (await client).close(); },
  });
}
