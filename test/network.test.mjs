import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { requestBytes, raceAbort } from '../dist/network.js';
import { loadConfig } from '../dist/config.js';

test('already-cancelled race still handles an operation that rejects later', async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(raceAbort(Promise.reject(new Error('sensitive DNS failure')), controller.signal), /cancelled or timed out/);
  await assert.rejects(raceAbort(Promise.resolve('too late'), controller.signal), /cancelled or timed out/);
  await delay(20); // node:test also fails the test if an unhandled rejection escapes.
});

test('cancellation handles later rejection from an outstanding operation', async () => {
  const controller = new AbortController();
  const result = raceAbort(delay(30).then(() => { throw new Error('late lookup failure'); }), controller.signal);
  controller.abort(); await assert.rejects(result, /cancelled or timed out/);
  await delay(50);
});

async function fixture(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return new URL(`http://127.0.0.1:${server.address().port}/signed-upload?secret=must-not-log`);
}

test('failed upload source is handled together with the aborted HTTP response', async t => {
  const url = await fixture(t, (request, response) => { request.on('error', () => {}); request.resume(); });
  async function* source() { yield Buffer.alloc(64 * 1024); throw new Error('source failure'); }
  await assert.rejects(requestBytes(url, { method: 'PUT', headers: {}, body: source(), length: 1024 ** 2, storage: true },
    loadConfig({ REQUEST_TIMEOUT_MS: '100' }), new AbortController().signal, true), /source failure/);
  await delay(30);
});

test('upload HTTP failure stops a still-running source without unhandled rejection', async t => {
  const url = await fixture(t, (request, response) => {
    request.on('error', () => {}); request.resume(); response.writeHead(500); response.end('private upstream details');
  });
  let closed = false;
  async function* source() {
    try { yield Buffer.alloc(64 * 1024); await delay(30); yield Buffer.alloc(64 * 1024); }
    finally { closed = true; }
  }
  await assert.rejects(requestBytes(url, { method: 'PUT', headers: {}, body: source(), length: 128 * 1024, storage: true },
    loadConfig({ REQUEST_TIMEOUT_MS: '100' }), new AbortController().signal, true), /HTTP 500/);
  await delay(50); assert.equal(closed, true);
});

test('upload deadline and explicit abort reject safely while both promises are outstanding', async t => {
  const url = await fixture(t, request => { request.on('error', () => {}); request.resume(); });
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    let closed = false;
    async function* source() {
      try { yield Buffer.alloc(64 * 1024); await delay(150); yield Buffer.alloc(64 * 1024); }
      finally { closed = true; }
    }
    const result = requestBytes(url, { method: 'PUT', headers: {}, body: source(), length: 128 * 1024, storage: true },
      loadConfig({ REQUEST_TIMEOUT_MS: '100' }), controller.signal, true);
    if (cancel) setTimeout(() => controller.abort(), 20);
    await assert.rejects(result);
    await delay(200); assert.equal(closed, true);
  }
});
