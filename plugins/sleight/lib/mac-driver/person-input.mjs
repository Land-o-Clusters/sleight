export function createPersonInput({ driver, stop, now = () => performance.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const checkpoint = async (check = () => {}) => { check(); stop?.check(); };
  async function touch(window, { check = () => {}, waitedForPersonMs = 0 } = {}) {
    const began = now(), cap = Math.max(0, 20000 - Math.max(0, waitedForPersonMs));
    while (now() - began < cap) {
      await checkpoint(check);
      const state = await driver.request('personState', { windowId: window.windowId, processStart: window.processStart }, { timeoutMs: 250 });
      await checkpoint(check);
      if (state.targetActive === false) return { personPaused: false };
      await sleep(20);
    }
    return { isError: false, personPaused: true, delivery: 'not-sent', retry: 'read-first',
      note: 'Still paused, the person is using the app. This action was not sent. Call again to continue.' };
  }
  return Object.freeze({ touch, checkpoint, close() {} });
}
