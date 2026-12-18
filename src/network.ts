import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpRequest, type OutgoingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { once } from 'node:events';
import type { Config } from './config.js';
import { isLoopbackHost } from './config.js';
import { checkAbort, fail, SafeError, RecoverableError, RemoteError, type GatewayErrorCode } from './errors.js';

function remoteFailure(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    && ['ABORT_ERR', 'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code))
    throw new RecoverableError('Remote connection failed, was cancelled, or timed out.');
  throw error;
}

function knownCode(bytes: Buffer): GatewayErrorCode | undefined {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || !('error' in value) || !value.error || typeof value.error !== 'object' || !('code' in value.error)) return undefined;
    return value.error.code === 'video_expired' || value.error.code === 'video_not_ready' ? value.error.code : undefined;
  } catch { return undefined; }
}

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a = 0, b = 0, c = 0] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 192 && b === 0) || (a === 192 && b === 88 && c === 99)
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113));
  }
  // Restrict IPv6 to native global-unicast. Exclude documentation, Teredo,
  // 6to4 and mapped addresses so private IPv4 cannot bypass this policy.
  if (isIP(address) !== 6) return false;
  const lower = new URL(`https://[${address}]/`).hostname.slice(1, -1);
  return isIP(lower) === 6 && /^[23]/.test(lower)
    && !/^2001:(?:0*:|db8:|0?2:|1[0-9a-f]:|2[0-9a-f]:)/.test(lower)
    && !lower.startsWith('2002:');
}

export function validateDestination(url: URL, storage = false, allowHttpStorageLoopback = false): void {
  const loopback = (!storage || allowHttpStorageLoopback) && isLoopbackHost(url.hostname);
  // Explicit gateways accept HTTP(S); signed storage keeps its HTTPS and public-address policy.
  const supportedProtocol = url.protocol === 'https:' || url.protocol === 'http:' && (!storage || loopback);
  if (url.username || url.password || url.hash || !supportedProtocol)
    fail('Unsafe network destination refused.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (storage && isIP(host) && !publicAddress(host) && !loopback) fail('Unsafe network destination refused.');
  if (storage && host.toLowerCase() === 'localhost' && !loopback) fail('Unsafe network destination refused.');
}

export async function raceAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let listener: (() => void) | undefined;
  try {
    // Attach both branches even when already cancelled: the operation may
    // already be running (DNS lookup) and can reject after cancellation.
    const cancelled = new Promise<never>((_, reject) => {
      listener = () => reject(new RecoverableError('Operation cancelled or timed out.'));
      if (signal.aborted) listener();
      else signal.addEventListener('abort', listener, { once: true });
    });
    return await Promise.race([cancelled, operation]);
  } finally { if (listener) signal.removeEventListener('abort', listener); }
}

interface RequestSpec {
  method: 'POST' | 'PUT';
  headers: OutgoingHttpHeaders;
  body: Buffer | AsyncIterable<Buffer>;
  length: number;
  storage?: boolean;
}

export async function requestBytes(url: URL, spec: RequestSpec, config: Config, parent: AbortSignal, allowHttpStorageLoopback = false): Promise<Buffer> {
  validateDestination(url, spec.storage, allowHttpStorageLoopback);
  const local = new AbortController();
  const signal = AbortSignal.any([parent, local.signal, AbortSignal.timeout(config.requestTimeoutMs)]);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await raceAbort(lookup(host, { all: true, verbatim: true }), signal).catch(remoteFailure);
  const loopback = (!spec.storage || allowHttpStorageLoopback) && isLoopbackHost(url.hostname);
  // The explicitly configured gateway may use HTTP or HTTPS on public or private
  // networks. Only dynamically supplied storage targets require public IPs.
  if (!addresses.length || (spec.storage && addresses.some(({ address }) => !publicAddress(address) && !(loopback && isLoopbackHost(address)))))
    fail('Unsafe network destination refused.');
  const pinned = addresses[0]!;
  checkAbort(signal);
  const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
    method: spec.method, headers: { ...spec.headers, 'content-length': spec.length },
    agent: false, signal, maxHeaderSize: 16 * 1024,
    ...(url.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
    lookup: (_host, options, callback) => {
      if (options.all) callback(null, [pinned]);
      else callback(null, pinned.address, pinned.family);
    },
  });
  try {
    const response = new Promise<Buffer>((resolve, reject) => {
      request.on('error', reject);
      request.on('response', incoming => {
        const status = incoming.statusCode ?? 0;
        const failed = status < 200 || status >= 300;
        // Read a small bounded error envelope only to recognize documented
        // codes. Never retain or expose arbitrary upstream messages or links.
        const limit = failed ? Math.min(config.maxResponseBytes, 64 * 1024) : config.maxResponseBytes;
        const chunks: Buffer[] = [];
        let size = 0;
        incoming.on('error', reject);
        incoming.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            incoming.destroy();
            reject(failed ? new RemoteError(status) : new SafeError('Remote response exceeds the configured limit.'));
          } else chunks.push(chunk);
        });
        incoming.on('end', () => {
          const bytes = Buffer.concat(chunks);
          if (failed) reject(new RemoteError(status, spec.storage ? undefined : knownCode(bytes)));
          else resolve(bytes);
        });
      });
    });
    const upload = (async () => {
      let sent = 0;
      const chunks = Buffer.isBuffer(spec.body) ? [spec.body] : spec.body;
      for await (const chunk of chunks) {
        checkAbort(signal);
        sent += chunk.length;
        if (sent > spec.length) fail('File changed during the operation.');
        if (!request.write(chunk)) await once(request, 'drain', { signal });
      }
      if (sent !== spec.length) fail('File changed during the operation.');
      request.end();
    })();
    const [result] = await Promise.all([response, upload]);
    return result;
  } catch (error) { remoteFailure(error); }
  finally { local.abort(); request.destroy(); }
}

export function uploadHeaders(value: unknown, mime: string): OutgoingHttpHeaders {
  if (value === undefined) return { 'content-type': mime };
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Invalid gateway upload headers.');
  const entries = Object.entries(value);
  if (entries.length > 30) fail('Invalid gateway upload headers.');
  const headers: Record<string, string> = { 'content-type': mime };
  for (const [name, content] of entries) {
    const key = name.toLowerCase();
    // Storage receives only the gateway's signing headers. Never carry bearer
    // credentials, cookies, forwarding, host, or connection headers across.
    if (!/^(?:content-type|content-md5|digest|x-amz-[a-z0-9-]+|x-goog-[a-z0-9-]+|x-ms-[a-z0-9-]+)$/.test(key)
      || typeof content !== 'string' || content.length > 4096 || /[^\x20-\x7e]/.test(content)
      || (key === 'content-type' && content !== mime)) fail('Unsafe gateway upload headers refused.');
    headers[key] = content;
  }
  return headers;
}
