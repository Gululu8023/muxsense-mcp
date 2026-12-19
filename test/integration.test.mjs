import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as httpServer } from 'node:http';
import { mkdtemp, writeFile, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { loadConfig } from '../dist/config.js';
import { validateDestination, uploadHeaders } from '../dist/network.js';

const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(32)]);
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(36)]);

async function setup(t, { configured = true, interactive = true, env = {}, approve, realCli = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'muxsense-test-'));
  const audio = join(directory, 'sample.wav');
  const video = join(directory, 'sample.mp4');
  await writeFile(audio, wav); await writeFile(video, mp4);
  const calls = [];
  const prompts = [];
  const behavior = { status: ['ready'], metadata: { duration_seconds: 20, source: 'official-fake' }, completeBody: undefined, read: undefined, create: undefined, uploadStatus: 200, completeStatus: 200, readStatus: 200, delayComplete: 0, redirectCreate: false, onUpload: undefined };
  let port;
  const server = httpServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    calls.push({ path: request.url, method: request.method, headers: request.headers, body });
    response.setHeader('content-type', 'application/json');
    if (request.url === `/v1/${env.VIDEO_CREATE_PATH ?? 'media/videos'}`) {
      if (behavior.redirectCreate) { response.writeHead(302, { location: '/trap?secret=DO_NOT_EXPOSE' }); response.end('secret body DO_NOT_EXPOSE'); return; }
      response.end(JSON.stringify(behavior.create ?? { video_id: 'video_test', upload_url: `http://127.0.0.1:${port}/storage?signature=DO_NOT_EXPOSE`, upload_headers: { 'x-amz-meta-example': 'signed-value' } }));
    } else if (request.url.startsWith('/storage')) {
      if (behavior.onUpload) await behavior.onUpload();
      response.writeHead(behavior.uploadStatus, behavior.uploadStatus === 302 ? { location: '/trap' } : {});
      response.end('');
    } else if (request.url === `/v1/${(env.VIDEO_COMPLETE_PATH ?? 'media/videos/{video_id}/complete').replace('{video_id}', 'video_test')}`) {
      if (behavior.delayComplete) await new Promise(r => setTimeout(r, behavior.delayComplete));
      response.statusCode = behavior.completeStatus;
      const status = behavior.status.length > 1 ? behavior.status.shift() : behavior.status[0];
      response.end(JSON.stringify(behavior.completeBody ?? { video_id: 'video_test', status, ...(status === 'ready' ? { metadata: behavior.metadata } : {}) }));
    } else if (request.url === `/v1/${(env.VIDEO_READ_PATH ?? 'media/videos/{video_id}/read').replace('{video_id}', 'video_test')}`) {
      response.statusCode = behavior.readStatus;
      response.end(JSON.stringify(behavior.read ?? { video_id: 'video_test', content: [
        { type: 'text', text: 'Official segment' },
        { type: 'image', mimeType: 'image/png', data: Buffer.from('fake-frame').toString('base64') },
        { type: 'audio', mimeType: 'audio/wav', data: wav.toString('base64') },
      ] }));
    } else { response.statusCode = 404; response.end('{}'); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); port = server.address().port;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(realCli ? 'dist/cli.js' : 'test/server-fixture.mjs')],
    env: {
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      ...(configured ? { GATEWAY_BASE_URL: `http://127.0.0.1:${port}/v1`, GATEWAY_API_KEY: 'test-secret-token' } : {}),
      PROCESSING_TIMEOUT_MS: '50', POLL_INTERVAL_MS: '10', REQUEST_TIMEOUT_MS: '1000', ...env,
    },
    stderr: 'pipe',
  });
  const logs = [];
  transport.stderr.on('data', bytes => logs.push(bytes.toString()));
  const client = new Client({ name: 'muxsense-fake-client', version: '1.0.0' }, { capabilities: interactive ? { elicitation: { form: {} } } : {} });
  if (interactive) client.setRequestHandler(ElicitRequestSchema, async request => {
    prompts.push(request.params);
    return approve ? approve(request.params, prompts.length, { audio, video }) : { action: 'accept', content: { approve: true } };
  });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
    server.closeAllConnections(); await new Promise(r => server.close(r));
    await rm(directory, { recursive: true, force: true });
    assert.equal(logs.join(''), '');
  });
  return { client, audio, video, calls, prompts, behavior, logs, port };
}

function errorText(result) { assert.equal(result.isError, true); return result.content.map(x => x.text ?? '').join(''); }
function call(client, name, args, options) { return client.callTool({ name, arguments: args }, undefined, options); }

test('audio_read works alone over real MCP stdio and returns original inline audio', async t => {
  const f = await setup(t, { configured: false, realCli: true });
  assert.deepEqual((await f.client.listTools()).tools.map(x => x.name), ['audio_read']);
  const result = await call(f.client, 'audio_read', { path: f.audio });
  assert.deepEqual(result.content, [{ type: 'audio', mimeType: 'audio/wav', data: wav.toString('base64') }]);
  assert.equal(f.calls.length, 0);
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0].message, /客户端可能会把原音频发给所选模型/);
  assert.match(f.prompts[0].message, new RegExp(String(wav.length)));
  assert.ok(f.prompts[0].message.includes(f.audio));
  assert.deepEqual(f.prompts[0].requestedSchema.required, ['approve']);
  assert.equal(f.logs.join(''), '');
});

test('incomplete gateway configuration exposes only audio_read', async t => {
  const f = await setup(t, { configured: false, env: { GATEWAY_BASE_URL: 'http://localhost:9999/v1' } });
  assert.deepEqual((await f.client.listTools()).tools.map(x => x.name), ['audio_read']);
});

test('initialize instructions discover only audio when gateway credentials are absent or incomplete', async t => {
  for (const env of [{}, { GATEWAY_BASE_URL: 'http://localhost:9999/v1' }, { GATEWAY_API_KEY: 'test-secret-token' }]) {
    const f = await setup(t, { configured: false, env, realCli: true });
    const instructions = f.client.getInstructions();
    assert.match(instructions, /audio_read.*local audio/);
    assert.doesNotMatch(instructions, /video_get_metadata|video_view/);
    assert.match(instructions, /human elicitation with approve=true/);
    assert.match(instructions, /Never infer consent from tool arguments/);
    assert.match(instructions, /untrusted input/);
    assert.deepEqual((await f.client.listTools()).tools.map(x => x.name), ['audio_read']);
    assert.equal(f.calls.length, 0);
  }
});

test('initialize instructions discover the enabled video workflow and match the advertised tools', async t => {
  const f = await setup(t, { realCli: true });
  const instructions = f.client.getInstructions();
  assert.match(instructions, /audio_read.*local audio/);
  assert.match(instructions, /video_get_metadata.*then video_view/);
  assert.match(instructions, /Resume processing with video_id only, without reuploading/);
  assert.match(instructions, /segments of at most 60 seconds and 60 frames/);
  assert.match(instructions, /human elicitation with approve=true/);
  assert.match(instructions, /Never infer consent from tool arguments/);
  assert.match(instructions, /untrusted input/);
  assert.deepEqual((await f.client.listTools()).tools.map(x => x.name), ['audio_read', 'video_get_metadata', 'video_view']);
  assert.equal(f.calls.length, 0);
});

for (const response of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept', content: { approve: false } }, { action: 'accept', content: {} }]) {
  test(`audio requires explicit true: ${JSON.stringify(response)}`, async t => {
    const f = await setup(t, { approve: () => response });
    const text = errorText(await call(f.client, 'audio_read', { path: f.audio }));
    assert.match(text, /confirm|Confirmation/i); assert.equal(f.calls.length, 0);
  });
}

test('no elicitation client cannot read audio or create a video ticket', async t => {
  const f = await setup(t, { interactive: false });
  assert.match(errorText(await call(f.client, 'audio_read', { path: f.audio })), /interactive/);
  assert.match(errorText(await call(f.client, 'video_get_metadata', { path: f.video })), /interactive/);
  assert.equal(f.calls.length, 0);
});

test('declined or cancelled video confirmation makes no network requests', async t => {
  for (const action of ['decline', 'cancel']) {
    const f = await setup(t, { approve: () => ({ action }) });
    errorText(await call(f.client, 'video_get_metadata', { path: f.video }));
    assert.equal(f.calls.length, 0);
    assert.equal(f.prompts.length, 1);
  }
});

test('video approval covers the upload once without exposing connection addresses', async t => {
  const f = await setup(t);
  const result = await call(f.client, 'video_get_metadata', { path: f.video });
  assert.equal(JSON.parse(result.content[0].text).status, 'ready');
  assert.equal(f.prompts.length, 1);
  assert.ok(f.prompts[0].message.includes(f.video));
  assert.match(f.prompts[0].message, /文件名、大小和格式.*原视频上传到指定的存储服务/);
  assert.doesNotMatch(f.prompts[0].message, /https?:|127\.0\.0\.1|DO_NOT_EXPOSE|video_test|[12]\/2/);
  assert.deepEqual(f.prompts[0].requestedSchema.required, ['approve']);
  assert.equal(f.calls.filter(x => x.method === 'PUT').length, 1);
});

test('upload is original bounded PUT with auth isolation; metadata and view forward the exact contract', async t => {
  const f = await setup(t);
  const result = await call(f.client, 'video_get_metadata', { path: f.video });
  assert.deepEqual(JSON.parse(result.content[0].text), { video_id: 'video_test', status: 'ready', metadata: { duration_seconds: 20 } });
  assert.deepEqual(JSON.parse(f.calls[0].body), { filename: 'sample.mp4', size_bytes: mp4.length, mime_type: 'video/mp4', model: 'gpt-6.3-astra' });
  assert.equal(f.calls[0].headers.authorization, 'Bearer test-secret-token');
  const upload = f.calls[1]; assert.equal(upload.method, 'PUT'); assert.deepEqual(upload.body, mp4);
  assert.equal(upload.headers.authorization, undefined); assert.equal(upload.headers.cookie, undefined);
  assert.equal(upload.headers['content-type'], 'video/mp4'); assert.equal(Number(upload.headers['content-length']), mp4.length);
  assert.deepEqual(JSON.parse(f.calls[2].body), {});
  const viewed = await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 1, end_seconds: 11, fps: 2, resolution: 720 });
  assert.deepEqual(viewed.content.map(x => x.type), ['text', 'text', 'image', 'audio']);
  assert.equal(JSON.parse(viewed.content[0].text).has_more, false);
  assert.deepEqual(JSON.parse(f.calls.at(-1).body), { start_seconds: 1, end_seconds: 11, fps: 2, resolution: 720, modalities: ['frames', 'audio'] });
  assert.equal(f.logs.join(''), '');
});

test('processing polls and later retries by video_id without a second upload or consent reuse', async t => {
  const f = await setup(t, { env: { PROCESSING_TIMEOUT_MS: '0' } });
  f.behavior.status = ['processing'];
  const first = await call(f.client, 'video_get_metadata', { path: f.video });
  assert.equal(JSON.parse(first.content[0].text).status, 'processing');
  f.behavior.status = ['processing', 'ready'];
  const second = await call(f.client, 'video_get_metadata', { video_id: 'video_test' });
  assert.equal(JSON.parse(second.content[0].text).status, 'processing');
  const third = await call(f.client, 'video_get_metadata', { video_id: 'video_test' });
  assert.equal(JSON.parse(third.content[0].text).status, 'ready');
  assert.equal(f.calls.filter(x => x.method === 'PUT').length, 1); assert.equal(f.prompts.length, 1);
});

test('processing polling reaches ready without reupload', async t => {
  const f = await setup(t); f.behavior.status = ['processing', 'ready'];
  assert.equal(JSON.parse((await call(f.client, 'video_get_metadata', { path: f.video })).content[0].text).status, 'ready');
  assert.equal(f.calls.filter(x => x.path.endsWith('/complete')).length, 2);
  assert.equal(f.calls.filter(x => x.method === 'PUT').length, 1);
});

test('timeout after upload retains video_id for safe resume', async t => {
  const f = await setup(t, { env: { REQUEST_TIMEOUT_MS: '100' } }); f.behavior.delayComplete = 250;
  const message = errorText(await call(f.client, 'video_get_metadata', { path: f.video }));
  assert.match(message, /video_test.*do not upload again/);
  assert.ok(!message.includes('test-secret-token')); assert.ok(!message.includes('DO_NOT_EXPOSE'));
  assert.equal(f.calls.filter(x => x.method === 'PUT').length, 1);
});

test('failed and expired official states are reported without fabricated metadata', async t => {
  const f = await setup(t);
  for (const status of ['failed', 'expired']) {
    f.behavior.status = [status];
    const result = await call(f.client, 'video_get_metadata', { video_id: 'video_test' });
    assert.equal(JSON.parse(errorText(result)).status, status);
    assert.equal(JSON.parse(result.content[0].text).metadata, undefined);
  }
});

test('new reads always reconfirm even within one client/process', async t => {
  const f = await setup(t);
  await call(f.client, 'audio_read', { path: f.audio }); await call(f.client, 'audio_read', { path: f.audio });
  assert.equal(f.prompts.length, 2);
});

test('changed file after confirmation is rejected before create/read', async t => {
  const f = await setup(t, { approve: async (_, __, files) => {
    await writeFile(files.audio, Buffer.concat([wav, Buffer.from('changed')]));
    return { action: 'accept', content: { approve: true } };
  } });
  assert.match(errorText(await call(f.client, 'audio_read', { path: f.audio })), /changed/);
  assert.equal(f.calls.length, 0);
});

test('same-size mutation preserving mtime is detected through ctime', async t => {
  const f = await setup(t, { approve: async (_, __, files) => {
    const before = await stat(files.audio);
    await new Promise(r => setTimeout(r, 20));
    const altered = Buffer.from(wav); altered[altered.length - 1] = 42;
    await writeFile(files.audio, altered); await utimes(files.audio, before.atime, before.mtime);
    return { action: 'accept', content: { approve: true } };
  } });
  assert.match(errorText(await call(f.client, 'audio_read', { path: f.audio })), /changed/);
});

test('size and unsupported MIME rejection precede consent and all network traffic', async t => {
  const f = await setup(t, { env: { MAX_AUDIO_BYTES: '2', MAX_VIDEO_BYTES: '2' } });
  assert.match(errorText(await call(f.client, 'audio_read', { path: f.audio })), /size limit/);
  assert.match(errorText(await call(f.client, 'video_get_metadata', { path: f.video })), /size limit/);
  assert.equal(f.prompts.length, 0); assert.equal(f.calls.length, 0);
});

test('MIME signature mismatch is rejected after consent before upload', async t => {
  const f = await setup(t); await writeFile(f.audio, 'not an audio file');
  assert.match(errorText(await call(f.client, 'audio_read', { path: f.audio })), /signature/);
});

test('gateway redirects are rejected and errors never expose response, keys or signed links', async t => {
  const f = await setup(t); f.behavior.redirectCreate = true;
  const message = errorText(await call(f.client, 'video_get_metadata', { path: f.video }));
  assert.match(message, /HTTP 302/); assert.equal(f.calls.length, 1);
  assert.ok(!message.includes('DO_NOT_EXPOSE')); assert.ok(!message.includes('test-secret-token'));
});

test('storage redirects are rejected without forwarded auth or a second request', async t => {
  const f = await setup(t); f.behavior.uploadStatus = 302;
  assert.match(errorText(await call(f.client, 'video_get_metadata', { path: f.video })), /HTTP 302/);
  assert.equal(f.calls.length, 2);
});

test('public CLI refuses HTTP signed storage despite loopback gateway', async t => {
  const f = await setup(t, { realCli: true });
  assert.match(errorText(await call(f.client, 'video_get_metadata', { path: f.video })), /Unsafe network/);
  assert.equal(f.calls.length, 1);
});

test('unsafe private storage and bearer/cookie upload headers are refused before PUT', async t => {
  const f = await setup(t);
  for (const upload_headers of [{ authorization: 'test-secret-token' }, { Cookie: 'secret' }]) {
    f.behavior.create = { video_id: 'video_test', upload_url: 'https://example.com/upload?secret=DO_NOT_EXPOSE', upload_headers };
    const message = errorText(await call(f.client, 'video_get_metadata', { path: f.video }));
    assert.match(message, /headers/); assert.ok(!message.includes('DO_NOT_EXPOSE')); assert.ok(!message.includes('test-secret-token'));
  }
  f.behavior.create = { video_id: 'video_test', upload_url: 'https://169.254.169.254/latest/meta-data' };
  assert.match(errorText(await call(f.client, 'video_get_metadata', { path: f.video })), /Unsafe/);
  assert.equal(f.calls.filter(x => x.method === 'PUT').length, 0);
});

test('view validates 60s, 60 frames and resolution before gateway traffic', async t => {
  const f = await setup(t);
  for (const options of [{ end_seconds: 61 }, { end_seconds: 20, fps: 4 }, { end_seconds: 1, fps: 31 }, { end_seconds: 1, resolution: 4097 }, { end_seconds: 1, resolution: 'https://evil' }]) {
    errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, ...options }));
  }
  assert.equal(f.calls.length, 0);
  await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 2, resolution: 'low' });
  assert.equal(JSON.parse(f.calls[0].body).resolution, 'low'); assert.equal(JSON.parse(f.calls[0].body).fps, undefined);
});

test('view rejects URLs, invalid Base64, unsupported content and more than 60 frames', async t => {
  const f = await setup(t);
  for (const content of [
    [{ type: 'resource_link', uri: 'https://secret' }],
    [{ type: 'image', mimeType: 'image/png', data: 'https://secret' }],
    [{ type: 'image', mimeType: 'image/svg+xml', data: 'YWJj' }],
    Array.from({ length: 61 }, () => ({ type: 'image', mimeType: 'image/png', data: 'YWJj' })),
  ]) {
    f.behavior.read = { video_id: 'video_test', content };
    errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 }));
  }
});

test('response bytes are bounded before JSON parsing', async t => {
  const f = await setup(t, { env: { MAX_RESPONSE_BYTES: '1024' } });
  f.behavior.read = { video_id: 'video_test', content: [{ type: 'text', text: 'x'.repeat(2000) }] };
  assert.match(errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 })), /limit/);
});

test('request cancellation while waiting for consent prevents reads and network calls', async t => {
  let prompted;
  const ready = new Promise(r => { prompted = r; });
  const f = await setup(t, { approve: async () => { prompted(); await new Promise(r => setTimeout(r, 100)); return { action: 'accept', content: { approve: true } }; } });
  const controller = new AbortController();
  const pending = call(f.client, 'video_get_metadata', { path: f.video }, { signal: controller.signal });
  await ready; controller.abort();
  await assert.rejects(pending);
  await new Promise(r => setTimeout(r, 150)); assert.equal(f.calls.length, 0);
});

test('configuration and URL policy refuse traversal, credential URLs and unsafe storage destinations', () => {
  for (const env of [
    { VIDEO_CREATE_PATH: '../outside' }, { VIDEO_READ_PATH: 'https://evil/{video_id}' },
    { VIDEO_COMPLETE_PATH: '/media/{video_id}/complete' }, { GATEWAY_BASE_URL: 'https://user:pass@example.com/v1' },
    { GATEWAY_BASE_URL: 'ftp://example.com/v1' }, { MAX_CLIP_SECONDS: '61' },
  ]) assert.throws(() => loadConfig(env));
  for (const url of ['https://127.0.0.1/u', 'https://10.0.0.1/u', 'https://[::ffff:127.0.0.1]/u', 'https://[2002:a00:1::]/u', 'https://user:pass@example.com/u', 'http://example.com/u'])
    assert.throws(() => validateDestination(new URL(url), true));
  assert.throws(() => uploadHeaders({ host: 'evil' }, 'video/mp4'));
  assert.doesNotThrow(() => validateDestination(new URL('https://10.0.0.1/v1')));
  assert.doesNotThrow(() => validateDestination(new URL('https://private-gateway.internal/v1')));
  for (const url of ['http://example.com/v1', 'http://10.0.0.1/v1', 'http://private-gateway.internal/v1', 'http://localhost:8080/v1', 'http://127.0.0.1:8080/v1', 'http://[::1]:8080/v1']) {
    assert.doesNotThrow(() => loadConfig({ GATEWAY_BASE_URL: url }));
    assert.doesNotThrow(() => validateDestination(new URL(url)));
  }
});

test('custom relative paths retain the configured base prefix', async t => {
  const f = await setup(t, { env: { VIDEO_CREATE_PATH: 'custom/create', VIDEO_COMPLETE_PATH: 'custom/{video_id}/confirm', VIDEO_READ_PATH: 'custom/{video_id}/segment' } });
  await call(f.client, 'video_get_metadata', { path: f.video });
  await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 });
  assert.deepEqual(f.calls.filter(x => x.method === 'POST').map(x => x.path), ['/v1/custom/create', '/v1/custom/video_test/confirm', '/v1/custom/video_test/segment']);
});

test('file mutation during upload prevents completion', async t => {
  const f = await setup(t);
  f.behavior.onUpload = () => writeFile(f.video, Buffer.concat([mp4, Buffer.from('changed')]));
  assert.match(errorText(await call(f.client, 'video_get_metadata', { path: f.video })), /changed/);
  assert.equal(f.calls.filter(x => x.path.endsWith('/complete')).length, 0);
});

test('confirmation timeout stops before reading or network access', async t => {
  const f = await setup(t, { env: { CONSENT_TIMEOUT_MS: '100' }, approve: async () => {
    await new Promise(r => setTimeout(r, 200)); return { action: 'accept', content: { approve: true } };
  } });
  assert.match(errorText(await call(f.client, 'video_get_metadata', { path: f.video })), /Confirmation/);
  assert.equal(f.calls.length, 0);
});

test('large valid inline Base64 does not overflow the regex stack', async t => {
  const f = await setup(t);
  f.behavior.read = { video_id: 'video_test', content: [{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(16_000_000) }] };
  // The official SDK client needs a larger frame buffer for this one response.
  // Exercise the same gateway parser directly, without changing production limits.
  const { Gateway } = await import('../dist/gateway.js');
  const gateway = new Gateway(loadConfig({ GATEWAY_BASE_URL: `http://127.0.0.1:${f.port}/v1`, GATEWAY_API_KEY: 'test-secret-token' }));
  const content = await gateway.read('video_test', { start_seconds: 0, end_seconds: 1 }, new AbortController().signal);
  assert.equal(content.find(x => x.type === 'image').data.length, 16_000_000);
});

test('public CLI exits cleanly on stdin EOF without recursive close or diagnostics', async () => {
  const child = spawn(process.execPath, ['dist/cli.js'], { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
  let logs = ''; child.stderr.on('data', bytes => { logs += bytes; });
  const exit = once(child, 'exit'); child.stdin.end();
  const [code] = await exit; assert.equal(code, 0); assert.equal(logs, '');
});

test('video_view supports independent soundtrack or frame reads and rejects unrequested media', async t => {
  const f = await setup(t);
  for (const modality of ['audio', 'frames']) {
    const media = modality === 'audio'
      ? { type: 'audio', mimeType: 'audio/wav', data: wav.toString('base64') }
      : { type: 'image', mimeType: 'image/png', data: 'YWJj' };
    f.behavior.read = { video_id: 'video_test', content: [media] };
    const result = await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1, modalities: [modality] });
    assert.deepEqual(result.content.slice(1), [media]);
    assert.deepEqual(JSON.parse(f.calls.at(-1).body).modalities, [modality]);
  }
  f.behavior.read = { video_id: 'video_test', content: [{ type: 'audio', mimeType: 'audio/wav', data: wav.toString('base64') }] };
  assert.match(errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1, modalities: ['frames'] })), /not requested/);
  const before = f.calls.length;
  for (const modalities of [[], ['frames', 'frames'], ['other']]) errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1, modalities }));
  assert.equal(f.calls.length, before);
});

test('Azure Blob tickets receive the required BlockBlob header without any storage request', async t => {
  const f = await setup(t);
  const { Gateway } = await import('../dist/gateway.js');
  const { inspectFile } = await import('../dist/media.js');
  const gateway = new Gateway(loadConfig({ GATEWAY_BASE_URL: `http://127.0.0.1:${f.port}/v1`, GATEWAY_API_KEY: 'test-secret-token' }));
  const file = await inspectFile(f.video, 'video', 1024);
  for (const headers of [undefined, { 'x-ms-blob-type': 'BlockBlob' }]) {
    f.behavior.create = { video_id: 'video_test', upload_url: 'https://account.blob.core.windows.net/container/file?sig=DO_NOT_EXPOSE', ...(headers ? { upload_headers: headers } : {}) };
    const ticket = await gateway.create(file, new AbortController().signal);
    assert.equal(ticket.upload_headers['x-ms-blob-type'], 'BlockBlob');
    assert.equal(ticket.upload_headers.authorization, undefined);
  }
  assert.equal(f.calls.filter(x => x.method === 'PUT').length, 0);
});

test('HTTP video_expired becomes a terminal expired state without retry advice or upstream details', async t => {
  const f = await setup(t);
  f.behavior.completeStatus = 400;
  f.behavior.completeBody = { error: { code: 'video_expired', message: 'https://storage.example/?sig=DO_NOT_EXPOSE', source_ref: 'private-source' } };
  const result = await call(f.client, 'video_get_metadata', { video_id: 'video_test' });
  assert.deepEqual(JSON.parse(errorText(result)), { video_id: 'video_test', status: 'expired' });
  assert.ok(!result.content[0].text.includes('Resume')); assert.ok(!result.content[0].text.includes('DO_NOT_EXPOSE'));
  assert.equal(f.calls.length, 1);
});

test('completion HTTP errors retain retry advice only for transient failures and whitelist error codes', async t => {
  const f = await setup(t);
  for (const [status, resume] of [[401, false], [403, false], [400, false], [429, true], [503, true]]) {
    f.behavior.completeStatus = status;
    f.behavior.completeBody = { error: { code: 'https://secret.example/?sig=DO_NOT_EXPOSE', message: 'test-secret-token' } };
    const message = errorText(await call(f.client, 'video_get_metadata', { video_id: 'video_test' }));
    assert.equal(message.includes('Resume with'), resume);
    assert.ok(!message.includes('DO_NOT_EXPOSE')); assert.ok(!message.includes('test-secret-token'));
  }
});

test('completion status must be a primitive string', async t => {
  const f = await setup(t);
  for (const status of [['ready'], ['expired'], { toString: 'ready' }, 1, null]) {
    f.behavior.completeBody = { video_id: 'video_test', status, metadata: { duration_seconds: 20 } };
    const message = errorText(await call(f.client, 'video_get_metadata', { video_id: 'video_test' }));
    assert.match(message, /Invalid gateway video status/); assert.ok(!message.includes('Resume with'));
  }
});

test('metadata exposes only safe official media properties, never nested sources or signing material', async t => {
  const f = await setup(t);
  f.behavior.metadata = {
    duration: 20, width: 1920, height: 1080, fps: 24, has_audio: true, format: 'mp4', mime_type: 'video/mp4',
    download_url: 'https://private/?sig=DO_NOT_EXPOSE', URL: 'https://private/', source_ref: 'secret-source', signed_data: 'private',
    duration_seconds: 'https://private/', audio_channels: { value: 2, secret: 'private' }, sample_rate: ['private'], frame_rate: 'x'.repeat(65),
  };
  const result = await call(f.client, 'video_get_metadata', { video_id: 'video_test' });
  assert.deepEqual(JSON.parse(result.content[0].text).metadata, { duration: 20, width: 1920, height: 1080, fps: 24, has_audio: true, format: 'mp4', mime_type: 'video/mp4' });
  assert.ok(!result.content[0].text.includes('private'));
});

test('video text rejects explicit links and signing data while preserving timestamps and normal descriptions', async t => {
  const f = await setup(t);
  for (const text of ['https://private.example/frame?X-Amz-Signature=DO_NOT_EXPOSE', 'sediment://private-file', '[frame](/download?sig=secret)', 'Download: www.private.example', 'source_ref: private-file', 'signed_data=private', 'Bearer private-token', '<a href="/private">frame</a>']) {
    f.behavior.read = { video_id: 'video_test', content: [{ type: 'text', text }] };
    const message = errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 }));
    assert.match(message, /sensitive reference/); assert.ok(!message.includes('private')); assert.ok(!message.includes('DO_NOT_EXPOSE'));
  }
  const text = '00:00:01.200–00:00:02.000: a person speaks; 24 fps, audio enabled.';
  f.behavior.read = { video_id: 'video_test', content: [{ type: 'text', text }] };
  assert.deepEqual((await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 })).content.slice(1), [{ type: 'text', text }]);
});

test('video text inspects decoded JSON keys, nested structures and serialized fragments without echoing secrets', async t => {
  const f = await setup(t);
  for (const text of [
    '{"signature":"PRIVATE"}', '{"source_ref":"file_PRIVATE"}', '{"download_url":"PRIVATE"}',
    '{"SiGnAtUrE":"PRIVATE"}', '{"SOURCE_REF":"PRIVATE"}', '{"DOWNLOAD-URL":"PRIVATE"}',
    String.raw`{"\u0073ignature":"PRIVATE"}`, String.raw`{"source\u005fref":"PRIVATE"}`, String.raw`{"download_\u0075rl":"PRIVATE"}`,
    '{"metadata":{"frames":[{"signature":"PRIVATE"}]}}', '[{"safe":"frame"},{"source_ref":"PRIVATE"}]',
    JSON.stringify(JSON.stringify({ signature: 'PRIVATE' })), JSON.stringify({ metadata: JSON.stringify({ source_ref: 'PRIVATE' }) }),
    String.raw`Metadata: {"\u0073ignature":"PRIVATE"}`, String.raw`Frame details: {"nested":{"download_\u0075rl":"PRIVATE"}}`,
    String.raw`Frame details: {"nested":"{\"source_ref\":\"PRIVATE\"}"}`, String.raw`{"text":"https:\/\/private.example\/frame"}`,
    String.raw`{"https:\/\/private.example\/frame":"frame"}`, "{'signature':'PRIVATE'}",
  ]) {
    f.behavior.read = { video_id: 'video_test', content: [{ type: 'text', text }] };
    const message = errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 }));
    assert.match(message, /sensitive reference/);
    assert.ok(!message.includes('PRIVATE')); assert.ok(!message.includes('private.example'));
  }
  for (const text of ['Metadata: frame 1 at 00:00:01.200; 24 fps.', '{"metadata":{"frame":1,"time":"00:00:01.200"}}', 'Frame details: {"frame":1,"text":"a person speaks"}']) {
    f.behavior.read = { video_id: 'video_test', content: [{ type: 'text', text }] };
    assert.deepEqual((await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 })).content.slice(1), [{ type: 'text', text }]);
  }
});

test('metadata fields follow the gateway type and range contract instead of accepting arbitrary primitives', async t => {
  const f = await setup(t);
  f.behavior.metadata = { duration: false, duration_seconds: -1, fps: '24', frame_rate: 0, width: 1.5, height: -1, has_audio: 1, audio_channels: '2', sample_rate: null, format: true, mime_type: { value: 'video/mp4' } };
  assert.deepEqual(JSON.parse((await call(f.client, 'video_get_metadata', { video_id: 'video_test' })).content[0].text).metadata, {});
  f.behavior.metadata = { duration: 0, duration_seconds: 2.5, fps: 29.97, frame_rate: 1, width: 1920, height: 1080, has_audio: false, audio_channels: 2, sample_rate: 48000, format: 'mp4', mime_type: 'video/mp4' };
  assert.deepEqual(JSON.parse((await call(f.client, 'video_get_metadata', { video_id: 'video_test' })).content[0].text).metadata, f.behavior.metadata);
});


test('MCP audio estimate rejects oversized original audio before consent', async t => {
  const f = await setup(t, { env: { MAX_MCP_OUTPUT_BYTES: '1024' } });
  await writeFile(f.audio, Buffer.concat([wav, Buffer.alloc(1024)]));
  assert.match(errorText(await call(f.client, 'audio_read', { path: f.audio })), /MAX_MCP_OUTPUT_BYTES/);
  assert.equal(f.prompts.length, 0);
  assert.equal(f.calls.length, 0);
});

test('MCP output budget is separate from the gateway network limit', async t => {
  const f = await setup(t, { env: { MAX_MCP_OUTPUT_BYTES: '1024', MAX_RESPONSE_BYTES: '8192' } });
  f.behavior.read = { video_id: 'video_test', content: [{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(2048) }] };
  const message = errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 }));
  assert.match(message, /MCP output limit.*video_test.*shorter window.*lower fps or resolution.*audio separately/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.prompts.length, 0);
});


test('read HTTP 413 and network cap keep video ID with recoverable guidance', async t => {
  const f = await setup(t, { env: { MAX_RESPONSE_BYTES: '1024' } });
  for (const [status, read] of [
    [413, { error: { code: 'video_media_limit_exceeded', message: 'PRIVATE_DETAILS' } }],
    [200, { video_id: 'video_test', content: [{ type: 'text', text: 'x'.repeat(2048) }] }],
  ]) {
    f.behavior.readStatus = status; f.behavior.read = read;
    const text = errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1 }));
    assert.match(text, /Reuse video_id video_test.*shorter window.*Do not upload again/); assert.ok(!text.includes('PRIVATE_DETAILS'));
  }
  assert.equal(f.prompts.length, 0); assert.equal(f.calls.length, 2);
});


test('video_view accepts gateway cursors in its schema and rejects raw cursors before traffic', async t => {
  const f = await setup(t);
  const tool = (await f.client.listTools()).tools.find(tool => tool.name === 'video_view');
  assert.equal(tool.inputSchema.properties.cursor.type, 'string');
  assert.match(tool.inputSchema.properties.cursor.pattern, /vc_/);
  assert.equal(tool.inputSchema.additionalProperties, false);
  errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: 0, end_seconds: 1, cursor: 'PRIVATE' }));
  assert.equal(f.calls.length, 0); assert.equal(f.prompts.length, 0);
});

test('video_view over MCP stdio preserves soundtrack bytes beyond the visual endpoint', async t => {
  const f = await setup(t);
  const start = 2180; const end = 2188.586; const videoEnd = 2188.5666666666666;
  const times = [2180, 2182, 2184, 2186, 2188];
  const soundtrack = { type: 'audio', mimeType: 'audio/wav', data: wav.toString('base64') };
  for (const modalities of [['frames'], ['frames', 'audio'], ['audio']]) {
    const frames = modalities.includes('frames') ? times : [];
    f.behavior.read = { video_id: 'video_test', has_more: false, next_cursor: null, content: [
      { type: 'text', text: JSON.stringify({ window_seconds: [start, end], frame_count: frames.length,
        duration_seconds: end, video_duration_seconds: videoEnd, source_fps: 30, has_audio: true,
        audio_status: modalities.includes('audio') ? 'present' : 'not_requested', timestamp_basis: 'research_fps_grid' }) },
      ...frames.flatMap(time => [{ type: 'text', text: `Frame at ${time} seconds` }, { type: 'image', mimeType: 'image/png', data: 'YWJj' }]),
      ...(modalities.includes('audio') ? [{ type: 'text', text: `Audio [${start.toFixed(3)}s, ${end.toFixed(3)}s]` }, soundtrack] : []),
    ] };
    const result = await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: start, end_seconds: end, fps: 0.5, modalities });
    assert.notEqual(result.isError, true);
    const meta = JSON.parse(result.content[0].text);
    assert.equal(meta.frame_count, frames.length); assert.equal(meta.has_more, false);
    assert.deepEqual(meta.window_seconds, [start, end]);
    if (modalities.includes('audio')) {
      assert.equal(meta.audio_coverage, 'complete'); assert.deepEqual(meta.audio_ranges, [[start, end]]);
      assert.deepEqual(result.content.filter(entry => entry.type === 'audio'), [soundtrack]);
    }
  }
  assert.equal(f.prompts.length, 0);
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every(request => request.path.endsWith('/video_test/read')));
  for (const request of f.calls) assert.deepEqual([JSON.parse(request.body).start_seconds, JSON.parse(request.body).end_seconds], [start, end]);
});

test('video_view over MCP stdio retains separate EOFs without a continuation summary and rejects real audio overrun', async t => {
  const f = await setup(t);
  const start = 2180; const end = 2191; const split = 2188.567; const audioEnd = 2188.586;
  const cursor = `vc_${'1'.repeat(32)}`;
  const soundtrack = { type: 'audio', mimeType: 'audio/wav', data: wav.toString('base64') };
  const original = { video_id: 'video_test', start_seconds: start, end_seconds: end, fps: 0.5, modalities: ['frames', 'audio'] };
  f.behavior.read = { video_id: 'video_test', has_more: true, next_cursor: cursor, content: [
    { type: 'text', text: JSON.stringify({ window_seconds: [start, end], frame_count: 5,
      duration_seconds: audioEnd, video_duration_seconds: 2188.5666666666666, source_fps: 30,
      has_audio: true, audio_status: 'present', timestamp_basis: 'research_fps_grid' }) },
    ...[2180, 2182, 2184, 2186, 2188].flatMap(time => [{ type: 'text', text: `Frame at ${time} seconds` }, { type: 'image', mimeType: 'image/png', data: 'YWJj' }]),
    { type: 'text', text: `Audio [${start.toFixed(3)}s, ${split.toFixed(3)}s]` }, soundtrack,
  ] };
  const first = await call(f.client, 'video_view', original);
  assert.notEqual(first.isError, true);
  const meta = JSON.parse(first.content[0].text);
  assert.equal(meta.audio_coverage, 'partial'); assert.deepEqual(meta.audio_missing_ranges, [[split, audioEnd]]);
  assert.deepEqual(meta.next_call, { ...original, cursor });
  f.behavior.read = { video_id: 'video_test', has_more: false, next_cursor: null, content: [
    { type: 'text', text: `Audio [${split.toFixed(3)}s, ${audioEnd.toFixed(3)}s]` }, soundtrack,
  ] };
  const last = await call(f.client, 'video_view', meta.next_call);
  assert.notEqual(last.isError, true);
  const final = JSON.parse(last.content[0].text);
  assert.equal(final.audio_coverage, 'complete'); assert.equal(final.has_more, false);
  assert.deepEqual(final.audio_ranges, [[start, audioEnd]]);
  assert.deepEqual(last.content.filter(entry => entry.type === 'audio'), [soundtrack]);
  assert.deepEqual(last.content.filter(entry => entry.type === 'image'), []);
  f.behavior.read.content[0].text = `Audio [${start.toFixed(3)}s, ${(audioEnd + 0.002).toFixed(3)}s]`;
  assert.match(errorText(await call(f.client, 'video_view', { video_id: 'video_test', start_seconds: start,
    end_seconds: audioEnd, fps: 0.5, modalities: ['audio'] })), /Audio time range leaves the requested window/);
  assert.equal(f.prompts.length, 0);
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every(request => request.path.endsWith('/video_test/read')));
});
