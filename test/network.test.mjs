import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { requestBytes, raceAbort, validateStorageAddresses } from '../dist/network.js';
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


test('Fake-IP storage compatibility defaults on and accepts only strict booleans', () => {
  assert.equal(loadConfig({}).allowStorageFakeIp, true);
  assert.equal(loadConfig({ ALLOW_STORAGE_FAKE_IP: 'false' }).allowStorageFakeIp, false);
  assert.equal(loadConfig({ ALLOW_STORAGE_FAKE_IP: 'true' }).allowStorageFakeIp, true);
  for (const value of ['', '0', '1', 'TRUE', 'FALSE', 'yes', ' true', 'false ']) assert.throws(() => loadConfig({ ALLOW_STORAGE_FAKE_IP: value }));
});

test('Fake-IP only permits HTTPS domain DNS answers in 198.18/15 alongside public addresses', () => {
  const domain = new URL('https://storage.example/signed-upload');
  const answers = values => values.map(address => ({ address }));
  for (const fake of ['198.18.0.0', '198.18.255.255', '198.19.0.0', '198.19.255.255']) {
    assert.doesNotThrow(() => validateStorageAddresses(domain, answers([fake])));
    assert.throws(() => validateStorageAddresses(domain, answers([fake]), loadConfig({ ALLOW_STORAGE_FAKE_IP: 'false' }).allowStorageFakeIp));
    assert.doesNotThrow(() => validateStorageAddresses(domain, answers([fake]), true));
    assert.doesNotThrow(() => validateStorageAddresses(domain, answers([fake, '8.8.8.8']), true));
    assert.throws(() => validateStorageAddresses(new URL(`https://${fake}/upload`), answers([fake]), true));
  }
  for (const unsafe of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.0.1', '169.254.1.1', '100.64.0.1', '198.51.100.1', '::1', '::ffff:198.18.0.1'])
    assert.throws(() => validateStorageAddresses(domain, answers(['198.18.0.1', unsafe]), true));
  for (const address of ['8.8.8.8', '2606:4700:4700::1111'])
    assert.doesNotThrow(() => validateStorageAddresses(domain, answers([address])));
  for (const url of ['http://storage.example/upload', 'https://localhost/upload', 'https://localhost./upload', 'https://sub.localhost/upload', 'https://user:secret@storage.example/upload'])
    assert.throws(() => validateStorageAddresses(new URL(url), answers(['198.18.0.1']), true));
  assert.throws(() => validateStorageAddresses(domain, [], true));
});

test('gateway network errors expose only fixed safe video codes', async t => {
  for (const code of ['video_expired', 'video_not_ready', 'video_media_limit_exceeded', 'PRIVATE_UNKNOWN']) {
    const url = await fixture(t, (request, response) => {
      request.resume(); response.writeHead(413); response.end(JSON.stringify({ error: { code, message: 'PRIVATE_DETAILS' } }));
    });
    await assert.rejects(requestBytes(url, { method: 'POST', headers: {}, body: Buffer.from('{}'), length: 2 }, loadConfig({}), new AbortController().signal), error => {
      assert.equal(error.code, code === 'PRIVATE_UNKNOWN' ? undefined : code);
      assert.ok(!error.message.includes('PRIVATE'));
      if (code === 'video_expired') assert.match(error.message, /Do not retry this video ID/);
      return true;
    });
  }
});
