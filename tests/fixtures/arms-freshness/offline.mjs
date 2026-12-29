// Synthetic transport failure for the real CLI. No socket or subprocess can reach a release source.
globalThis.fetch = async () => new Response('offline fixture', { status: 503 });
