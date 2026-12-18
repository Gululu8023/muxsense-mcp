import { setTimeout as delay } from 'node:timers/promises';
import type { FileHandle } from 'node:fs/promises';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Config } from './config.js';
import { checkAbort, fail, RemoteError } from './errors.js';
import { requestBytes, uploadHeaders, validateDestination } from './network.js';
import { originalBytes, type FileIdentity } from './media.js';

export type MediaContent = Extract<CallToolResult['content'][number], { type: 'text' | 'image' | 'audio' }>;

export function videoId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) fail('Invalid video ID.');
  return value;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Invalid gateway response.');
  return value as Record<string, unknown>;
}

function safeMetadata(value: Record<string, unknown>): Record<string, number | boolean | string> {
  const safe: Record<string, number | boolean | string> = {};
  // Match MuxRelay provider/video.rs::safe_metadata: public media properties
  // only, with primitive values. Third-party source refs and signed data must
  // never become a model-visible attachment or capability.
  for (const key of ['duration', 'duration_seconds', 'width', 'height', 'fps', 'frame_rate', 'has_audio', 'audio_channels', 'sample_rate', 'format', 'mime_type']) {
    const entry = value[key];
    let valid = false;
    switch (key) {
      case 'duration': case 'duration_seconds': valid = typeof entry === 'number' && Number.isFinite(entry) && entry >= 0; break;
      case 'fps': case 'frame_rate': valid = typeof entry === 'number' && Number.isFinite(entry) && entry > 0; break;
      case 'width': case 'height': case 'audio_channels': case 'sample_rate':
        valid = typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0; break;
      case 'has_audio': valid = typeof entry === 'boolean'; break;
      case 'format': case 'mime_type': valid = typeof entry === 'string' && /^[A-Za-z0-9/_\-.]{1,64}$/.test(entry); break;
    }
    if (valid) safe[key] = entry as number | boolean | string;
  }
  return safe;
}

function sensitiveTextKey(key: string): boolean {
  const normalized = key.replace(/[\s_-]/g, '').toLowerCase();
  return /^(?:sig|signature|accesstoken|token|authorization|cookie|sourceref|downloadurl|uploadurl|sourceurl|signedurl|signeddata|url|uri|href|src|xamz[a-z0-9]+|xgoog[a-z0-9]+)$/.test(normalized);
}

function safeText(text: string): string {
  const reject = (): never => fail('Gateway text contains a link or sensitive reference; inline media is required.');
  const pending: unknown[] = [text];
  // Traverse parsed structures iteratively, and bound decoded work so deeply
  // serialized text cannot cause a stack overflow or unbounded reinspection.
  let budget = 1_048_576;
  let nodes = 65_536;
  while (pending.length) {
    if (--nodes < 0) reject();
    const value = pending.pop();
    if (typeof value !== 'string') {
      if (Array.isArray(value)) for (const entry of value) pending.push(entry);
      else if (value && typeof value === 'object') for (const [key, entry] of Object.entries(value)) {
        if (sensitiveTextKey(key)) reject();
        pending.push(key, entry);
      }
      continue;
    }
    budget -= value.length;
    if (budget < 0 || value.includes('://') || /\b(?:https?|ftp|file|data|sediment):|\bwww\.|\]\s*\(|\b(?:href|src)\s*=/i.test(value)
      || /\b(?:sig(?:nature)?|access_token|token|authorization|cookie|source_ref|download_url|upload_url|source_url|signed_url|signed_data|x-amz-[a-z0-9-]{1,128}|x-goog-[a-z0-9-]{1,128})(?:\s*["']\s*|\s*)[:=]|\bBearer\s+\S+/i.test(value)) reject();
    let parsed: unknown;
    let isJson = false;
    try { parsed = JSON.parse(value); isJson = true; } catch { /* Ordinary prose is allowed. */ }
    if (isJson) { pending.push(parsed); continue; }
    // Prose may contain a JSON fragment. Decode quoted tokens rather than
    // matching key spelling, so escaped quotes/Unicode and nested serialized
    // JSON receive the same inspection as a complete JSON document.
    for (let start = 0; start < value.length; start++) {
      if (value[start] !== '"') continue;
      let end = start + 1;
      for (; end < value.length; end++) {
        if (value[end] === '\\') end++;
        else if (value[end] === '"') break;
      }
      if (end >= value.length) break;
      let decoded: unknown;
      try { decoded = JSON.parse(value.slice(start, end + 1)); } catch { start = end; continue; }
      if (typeof decoded === 'string') {
        let next = end + 1;
        while (next < value.length && /\s/.test(value[next]!)) next++;
        if (value[next] === ':' && sensitiveTextKey(decoded)) reject();
        pending.push(decoded);
      }
      start = end;
    }
  }
  return text;
}

export interface VideoState {
  video_id: string;
  status: 'processing' | 'ready' | 'failed' | 'expired';
  metadata?: Record<string, unknown>;
}

export interface ReadOptions {
  start_seconds: number;
  end_seconds: number;
  fps?: number | undefined;
  resolution?: number | string | undefined;
  modalities?: ('frames' | 'audio')[] | undefined;
}

export class Gateway {
  constructor(private readonly config: Config, private readonly allowHttpStorageLoopback = false) {}

  get enabled(): boolean { return Boolean(this.config.gateway && this.config.apiKey); }

  get destination(): string { return this.config.gateway?.href ?? ''; }

  private url(path: string, id?: string): URL {
    if (!this.enabled) fail('Video tools require GATEWAY_BASE_URL and GATEWAY_API_KEY.');
    const url = new URL(id ? path.replace('{video_id}', videoId(id)) : path, this.config.gateway!);
    if (url.origin !== this.config.gateway!.origin || !url.pathname.startsWith(this.config.gateway!.pathname))
      fail('Gateway path escaped the configured prefix.');
    return url;
  }

  private async post(path: string, body: unknown, signal: AbortSignal, id?: string): Promise<Record<string, unknown>> {
    const data = Buffer.from(JSON.stringify(body));
    const bytes = await requestBytes(this.url(path, id), {
      method: 'POST', headers: { authorization: `Bearer ${this.config.apiKey!}`, 'content-type': 'application/json' },
      body: data, length: data.length,
    }, this.config, signal);
    try { return object(JSON.parse(bytes.toString('utf8'))); } catch { fail('Invalid gateway JSON response.'); }
  }

  async create(file: FileIdentity, signal: AbortSignal): Promise<{ video_id: string; upload_url: URL; upload_headers: ReturnType<typeof uploadHeaders> }> {
    const result = await this.post(this.config.createPath, {
      filename: file.filename, size_bytes: file.size, mime_type: file.mime, model: this.config.model,
    }, signal);
    const id = videoId(result.video_id);
    if (typeof result.upload_url !== 'string') fail('Invalid gateway upload destination.');
    let url: URL;
    try { url = new URL(result.upload_url); } catch { fail('Invalid gateway upload destination.'); }
    validateDestination(url, true, this.allowHttpStorageLoopback);
    const headers = uploadHeaders(result.upload_headers, file.mime);
    // Azure Blob signed PUT still requires the blob type; adding it does not
    // introduce gateway authorization and avoids treating block uploads as empty.
    if (url.hostname.endsWith('.blob.core.windows.net') && !headers['x-ms-blob-type']) headers['x-ms-blob-type'] = 'BlockBlob';
    return { video_id: id, upload_url: url, upload_headers: headers };
  }

  async upload(file: FileIdentity, handle: FileHandle, ticket: Awaited<ReturnType<Gateway['create']>>, signal: AbortSignal): Promise<void> {
    await requestBytes(ticket.upload_url, {
      method: 'PUT', headers: ticket.upload_headers, body: originalBytes(file, handle, signal), length: file.size, storage: true,
    }, this.config, signal, this.allowHttpStorageLoopback);
  }

  async complete(id: string, signal: AbortSignal): Promise<VideoState> {
    let result: Record<string, unknown>;
    try { result = await this.post(this.config.completePath, {}, signal, id); }
    catch (error) {
      if (error instanceof RemoteError && error.code === 'video_expired') return { video_id: id, status: 'expired' };
      throw error;
    }
    if (videoId(result.video_id) !== id || typeof result.status !== 'string' || !['processing', 'ready', 'failed', 'expired'].includes(result.status))
      fail('Invalid gateway video status.');
    if (result.metadata !== undefined) object(result.metadata);
    return { video_id: id, status: result.status as VideoState['status'],
      ...(result.metadata !== undefined ? { metadata: safeMetadata(object(result.metadata)) } : {}) };
  }

  async poll(id: string, signal: AbortSignal): Promise<VideoState> {
    const deadline = Date.now() + this.config.processingTimeoutMs;
    while (true) {
      checkAbort(signal);
      const result = await this.complete(id, signal);
      if (result.status !== 'processing' || Date.now() >= deadline) return result;
      await delay(Math.min(this.config.pollIntervalMs, Math.max(1, deadline - Date.now())), undefined, { signal });
    }
  }

  async read(id: string, options: ReadOptions, signal: AbortSignal): Promise<MediaContent[]> {
    const duration = options.end_seconds - options.start_seconds;
    const fps = options.fps;
    const modalities = options.modalities ?? ['frames', 'audio'];
    if (!Number.isFinite(duration) || duration <= 0 || duration > this.config.maxClipSeconds)
      fail('Read a positive video segment within MAX_CLIP_SECONDS. Split longer videos into segments.');
    if (fps !== undefined && (!Number.isFinite(fps) || fps <= 0 || fps > 30 || Math.ceil(duration * fps) > 60))
      fail('Use 0 < fps <= 30 and at most 60 requested frames per segment.');
    const result = await this.post(this.config.readPath, {
      ...options, modalities,
    }, signal, id);
    if (videoId(result.video_id) !== id || !Array.isArray(result.content) || result.content.length > 128)
      fail('Invalid gateway media response.');
    let frames = 0;
    return result.content.map(value => {
      const entry = object(value);
      if (entry.type === 'text' && typeof entry.text === 'string' && entry.text.length <= 262_144)
        return { type: 'text' as const, text: safeText(entry.text) };
      if ((entry.type !== 'image' && entry.type !== 'audio') || typeof entry.data !== 'string'
        || !entry.data.length || entry.data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(entry.data))
        fail('Gateway returned unsupported media content; expected inline Base64.');
      if (entry.type === 'image' && ++frames > 60) fail('Gateway returned more than 60 frames. Request a smaller segment.');
      if ((entry.type === 'image' && !modalities.includes('frames')) || (entry.type === 'audio' && !modalities.includes('audio')))
        fail('Gateway returned a media modality that was not requested.');
      const supported = entry.type === 'image'
        ? ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
        : ['audio/wav', 'audio/mpeg', 'audio/flac', 'audio/ogg', 'audio/aac', 'audio/mp4', 'audio/webm'];
      if (typeof entry.mimeType !== 'string' || !supported.includes(entry.mimeType)
          || Buffer.from(entry.data, 'base64').toString('base64') !== entry.data) fail('Invalid gateway media encoding or MIME type.');
      return { type: entry.type, mimeType: entry.mimeType, data: entry.data };
    });
  }
}
