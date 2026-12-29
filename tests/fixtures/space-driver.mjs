// Inert native protocol peer for the real driver client. No native helper loads.
import { createInterface } from 'node:readline';
import { DRIVER_CORE_METHODS, DRIVER_CODES } from '../../plugins/sleight/lib/mac-driver/protocol.mjs';
const lines = createInterface({ input: process.stdin });
const window = { windowId: '9', processStart: '8', pid: 7 };
let readId = 0;
for await (const line of lines) {
  const request = JSON.parse(line);
  const result = request.method === 'ping' ? { protocol: 'sleight.driver/1', apiVersion: 2, build: 'a'.repeat(64),
    methods: [...new Set([...DRIVER_CORE_METHODS, 'personState', 'settle', 'click', 'typeText', 'pressKey'])] } : request.method === 'health'
    ? { accessibility: true, screenRecording: true } : ['getApp', 'getAXState'].includes(request.method)
      ? { window, text: '0 standard window Witness\n\t1 button gcs3-click-1, enabled', readId: ++readId }
      : request.method === 'personState' ? { token: 'fixture-person', personTookOver: false } : {};
  const refusal = ['click', 'typeText'].includes(request.method);
  const response = { protocol: 'sleight.driver/1', platform: 'darwin', nonce: request.nonce, id: request.id, ok: !refusal,
    ...refusal ? { error: { code: 'NO_WINDOWS_AVAILABLE', message: 'The window is minimized or on another Space.',
      next: DRIVER_CODES.NO_WINDOWS_AVAILABLE.next, unhealthy: false, delivery: 'not-sent', retry: 'safe' } } : { result } };
  process.stdout.write(JSON.stringify(response) + '\n');
}
