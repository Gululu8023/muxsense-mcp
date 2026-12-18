#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

const controller = new AbortController();
try {
  const server = createServer(undefined, { signal: controller.signal });
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    controller.abort();
    void server.close().catch(() => { process.exitCode = 1; });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  process.stdin.once('end', close);
  server.server.onclose = () => controller.abort();
  const transport = new StdioServerTransport();
  await server.connect(transport);
} catch {
  // Stdio stdout is exclusively MCP JSON-RPC. Do not print exception details.
  process.stderr.write('MuxSense could not start. Check explicit environment configuration.\n');
  process.exitCode = 1;
}
