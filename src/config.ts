import { fail } from './errors.js';

export const DEFAULT_MCP_OUTPUT_BYTES = 7 * 1024 ** 2;

export interface Config {
  gateway?: URL;
  apiKey?: string;
  allowStorageFakeIp: boolean;
  model: string;
  createPath: string;
  completePath: string;
  readPath: string;
  maxAudioBytes: number;
  maxVideoBytes: number;
  maxResponseBytes: number;
  maxMcpOutputBytes: number;
  maxClipSeconds: number;
  requestTimeoutMs: number;
  processingTimeoutMs: number;
  pollIntervalMs: number;
  consentTimeoutMs: number;
}

function integer(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  if (env[key] === undefined) return fallback;
  if (!/^\d+$/.test(env[key]!)) fail(`Invalid ${key}.`);
  const value = Number(env[key]);
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(`Invalid ${key}.`);
  return value;
}

function boolean(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  if (env[key] === undefined) return fallback;
  if (env[key] === 'true') return true;
  if (env[key] === 'false') return false;
  fail(`Invalid ${key}.`);
}

function relativePath(value: string, template: boolean): string {
  const normalized = template ? value.replace('{video_id}', 'example') : value;
  if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(normalized)
      || (template && value.split('{video_id}').length !== 2)) fail('Video paths must be safe relative paths.');
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  let gateway: URL | undefined;
  let apiKey: string | undefined;
  if (env.GATEWAY_BASE_URL) {
    try { gateway = new URL(env.GATEWAY_BASE_URL); } catch { fail('Invalid GATEWAY_BASE_URL.'); }
    if (gateway.username || gateway.password || gateway.search || gateway.hash
        || !['https:', 'http:'].includes(gateway.protocol)) fail('Invalid GATEWAY_BASE_URL.');
    gateway.pathname = gateway.pathname.replace(/\/+$/, '') + '/';
  }
  if (env.GATEWAY_API_KEY) {
    if (!/^[\x21-\x7e]{1,8192}$/.test(env.GATEWAY_API_KEY)) fail('Invalid GATEWAY_API_KEY.');
    apiKey = env.GATEWAY_API_KEY;
  }
  const model = env.GATEWAY_MODEL ?? 'gpt-6.3-astra';
  if (!/^[A-Za-z0-9._:/-]{1,200}$/.test(model)) fail('Invalid GATEWAY_MODEL.');
  return {
    ...(gateway ? { gateway } : {}), ...(apiKey ? { apiKey } : {}), model,
    allowStorageFakeIp: boolean(env, 'ALLOW_STORAGE_FAKE_IP', true),
    createPath: relativePath(env.VIDEO_CREATE_PATH ?? 'media/videos', false),
    completePath: relativePath(env.VIDEO_COMPLETE_PATH ?? 'media/videos/{video_id}/complete', true),
    readPath: relativePath(env.VIDEO_READ_PATH ?? 'media/videos/{video_id}/read', true),
    maxAudioBytes: integer(env, 'MAX_AUDIO_BYTES', 20 * 1024 ** 2, 1, 100 * 1024 ** 2),
    maxVideoBytes: integer(env, 'MAX_VIDEO_BYTES', 512 * 1024 ** 2, 1, 8 * 1024 ** 3),
    maxResponseBytes: integer(env, 'MAX_RESPONSE_BYTES', 32 * 1024 ** 2, 1024, 32 * 1024 ** 2),
    maxMcpOutputBytes: integer(env, 'MAX_MCP_OUTPUT_BYTES', DEFAULT_MCP_OUTPUT_BYTES, 1024, 32 * 1024 ** 2),
    maxClipSeconds: integer(env, 'MAX_CLIP_SECONDS', 60, 1, 60),
    requestTimeoutMs: integer(env, 'REQUEST_TIMEOUT_MS', 60_000, 100, 600_000),
    processingTimeoutMs: integer(env, 'PROCESSING_TIMEOUT_MS', 120_000, 0, 3_600_000),
    pollIntervalMs: integer(env, 'POLL_INTERVAL_MS', 1_000, 10, 60_000),
    consentTimeoutMs: integer(env, 'CONSENT_TIMEOUT_MS', 300_000, 100, 1_800_000),
  };
}

export function isLoopbackHost(host: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host.toLowerCase());
}
