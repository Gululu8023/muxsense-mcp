// Run after npm pack and installing its tarball into .pack-smoke.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const path = resolve('.pack-smoke/packed.wav');
const audio = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(32)]);
await writeFile(path, audio);
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve('.pack-smoke/node_modules/muxsense-mcp/dist/cli.js')],
  env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
  stderr: 'pipe',
});
let logs = ''; transport.stderr.on('data', data => { logs += data; });
const client = new Client({ name: 'packed-consumer', version: '1.0.0' }, { capabilities: { elicitation: { form: {} } } });
client.setRequestHandler(ElicitRequestSchema, async request => {
  assert.ok(request.params.message.includes(path));
  return { action: 'accept', content: { approve: true } };
});
try {
  await client.connect(transport);
  assert.deepEqual((await client.listTools()).tools.map(x => x.name), ['audio_read']);
  const result = await client.callTool({ name: 'audio_read', arguments: { path } });
  assert.deepEqual(result.content, [{ type: 'audio', mimeType: 'audio/wav', data: audio.toString('base64') }]);
} finally { await client.close(); }
assert.equal(logs, '');
console.log('Packed npm installation: stdio discovery, explicit consent and original inline audio passed.');
