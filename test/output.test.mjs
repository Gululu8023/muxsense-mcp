import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, DEFAULT_MCP_OUTPUT_BYTES } from '../dist/config.js';
import { audioResponseBytes, boundResult, outputLimit, responseBytes } from '../dist/output.js';
import { registerTools } from '../dist/server.js';

const encodedBytes = (result, id) => Buffer.byteLength(JSON.stringify({ result, jsonrpc: '2.0', id }) + '\n', 'utf8');

test('output budget validates bounds and falls back for an old hot-reload config', () => {
  assert.equal(loadConfig({}).maxMcpOutputBytes, 7 * 1024 ** 2);
  assert.equal(DEFAULT_MCP_OUTPUT_BYTES, 7 * 1024 ** 2);
  for (const value of ['1023', '33554433', '1.5', '-1', '']) assert.throws(() => loadConfig({ MAX_MCP_OUTPUT_BYTES: value }));
  for (const value of ['1024', '33554432']) assert.equal(loadConfig({ MAX_MCP_OUTPUT_BYTES: value }).maxMcpOutputBytes, Number(value));
  const old = loadConfig({}); delete old.maxMcpOutputBytes;
  assert.equal(outputLimit(old), DEFAULT_MCP_OUTPUT_BYTES);
});

test('UTF-8 output accounting includes escaped request IDs, envelope and newline exactly', () => {
  const result = { content: [{ type: 'text', text: '视频😀\n"' }] };
  for (const id of [1, 0, '请求😀"\n']) {
    assert.equal(responseBytes(result, id), encodedBytes(result, id));
    const bytes = responseBytes(result, id);
    assert.equal(boundResult(result, id, bytes, 'smaller'), result);
    assert.equal(boundResult(result, id, bytes - 1, 'smaller').isError, true);
  }
});

test('audio size estimate matches exact original Base64 output for all remainders', () => {
  for (const size of [1, 2, 3, 4, 511, 512, 513]) {
    const result = { content: [{ type: 'audio', mimeType: 'audio/wav', data: Buffer.alloc(size).toString('base64') }] };
    assert.equal(audioResponseBytes(size, 'audio/wav', '请求😀'), encodedBytes(result, '请求😀'));
  }
});

test('pathological request IDs retain the smallest tool error without rewriting IDs', () => {
  const result = boundResult({ content: [{ type: 'text', text: 'oversized'.repeat(1000) }] }, 'x'.repeat(2000), 1024, 'Retry smaller.');
  assert.deepEqual(result, { isError: true, content: [] });
  assert.ok(responseBytes(result, 'x'.repeat(2000)) > 1024);
});

test('all shared tool callbacks guard final errors including large request IDs', async () => {
  const callbacks = new Map();
  registerTools({ server: {}, registerTool(name, _, callback) { callbacks.set(name, callback); } }, loadConfig({ MAX_MCP_OUTPUT_BYTES: '1024' }));
  const result = await callbacks.get('audio_read')({ path: 'relative.wav' }, { signal: new AbortController().signal, requestId: 'x'.repeat(2000) });
  assert.deepEqual(result, { isError: true, content: [] });
});
