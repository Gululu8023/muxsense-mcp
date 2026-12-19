import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { DEFAULT_MCP_OUTPUT_BYTES, type Config } from './config.js';

export function outputLimit(config: Config): number {
  // Source reload retains the startup config, which may predate this field.
  return config.maxMcpOutputBytes ?? DEFAULT_MCP_OUTPUT_BYTES;
}

export function responseBytes(result: CallToolResult, requestId: string | number): number {
  // Match the SDK stdio JSON-RPC envelope and its terminating newline exactly.
  return Buffer.byteLength(JSON.stringify({ result, jsonrpc: '2.0', id: requestId }) + '\n', 'utf8');
}

export function audioResponseBytes(size: number, mime: string, requestId: string | number): number {
  const empty: CallToolResult = { content: [{ type: 'audio', mimeType: mime, data: '' }] };
  return responseBytes(empty, requestId) + 4 * Math.ceil(size / 3);
}

export function boundResult(result: CallToolResult, requestId: string | number, limit: number, message: string): CallToolResult {
  if (responseBytes(result, requestId) <= limit) return result;
  const error: CallToolResult = { isError: true, content: [{ type: 'text', text: message }] };
  if (responseBytes(error, requestId) <= limit) return error;
  const short: CallToolResult = { isError: true, content: [{ type: 'text', text: 'Output too large. Retry smaller.' }] };
  if (responseBytes(short, requestId) <= limit) return short;
  // A pathological request ID can exceed the budget by itself. Keep the ID and
  // connection intact and return the smallest protocol-valid tool error.
  return { isError: true, content: [] };
}
