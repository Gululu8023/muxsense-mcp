import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Config } from './config.js';
import { checkAbort, fail, RemoteError, ResponseLimitError, RecoverableError, safeMessage } from './errors.js';
import { requestBytes, uploadHeaders, validateDestination } from './network.js';
import { originalBytes, type FileIdentity } from './media.js';
import { videoPage, validateVideoPage, validateAudioWindow, videoSummary, sampleCount, type VideoProgress, type VideoPage, audioLabel, selectAudio, audioCovered, missingAudioRanges, mergeAudioRanges, type AudioRange } from './video-pages.js';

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
  return /^(?:sig|signature|accesstoken|token|authorization|cookie|sourceref|downloadurl|uploadurl|sourceurl|signedurl|signeddata|cursor|nextcursor|url|uri|href|src|xamz[a-z0-9]+|xgoog[a-z0-9]+)$/.test(normalized);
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
      || /\b(?:sig(?:nature)?|access_token|token|authorization|cookie|source_ref|download_url|upload_url|source_url|signed_url|signed_data|(?:next[\s_-]*)?cursor|x-amz-[a-z0-9-]{1,128}|x-goog-[a-z0-9-]{1,128})(?:\s*["']\s*|\s*)[:=]|\bBearer\s+\S+/i.test(value)) reject();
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
  cursor?: string | undefined;
}

function usesAwsOrGcsSigning(url: URL, headers: ReturnType<typeof uploadHeaders>): boolean {
  const providerKey = /^(?:x-(?:amz|goog)-|awsaccesskeyid$|googleaccessid$)/i;
  return Object.keys(headers).some(key => providerKey.test(key))
    || [...url.searchParams.keys()].some(key => providerKey.test(key));
}

interface AudioTrack {
  ranges: AudioRange[];
  end: number;
  next: ReadOptions | undefined;
  unverified: boolean;
}

interface VideoContinuation {
  videoId: string;
  parameters: string;
  audioKey: string;
  received: number;
  receivedKnown: boolean;
  lastTime: number | undefined;
  audio: AudioTrack;
  frameRequest: boolean;
  hasAudio: boolean | undefined;
  audioStatus: VideoPage['audioStatus'];
  frameEnd: number;
  expiresAt: number;
}

function gatewayCursor(value: unknown): value is string {
  return typeof value === 'string' && /^vc_[a-f0-9]{32}$/.test(value);
}

export class Gateway {
  // Only gateway tokens and delivery/progress facts live here, never upstream
  // cursors or media. A resumed token also works after this process restarts.
  private readonly continuations = new Map<string, VideoContinuation>();
  constructor(private readonly config: Config, private readonly allowHttpStorageLoopback = false) {}

  get enabled(): boolean { return Boolean(this.config.gateway && this.config.apiKey); }

  private url(path: string, id?: string): URL {
    if (!this.enabled) fail('Video tools require GATEWAY_BASE_URL and GATEWAY_API_KEY.');
    const url = new URL(id ? path.replace('{video_id}', videoId(id)) : path, this.config.gateway!);
    if (url.origin !== this.config.gateway!.origin || !url.pathname.startsWith(this.config.gateway!.pathname))
      fail('Gateway path escaped the configured prefix.');
    return url;
  }

  private async post(path: string, body: unknown, signal: AbortSignal, id?: string, budget?: { remaining: number }): Promise<Record<string, unknown>> {
    if (budget && budget.remaining <= 0) throw new ResponseLimitError('Video response limit reached.');
    const data = Buffer.from(JSON.stringify(body));
    const bytes = await requestBytes(this.url(path, id), {
      method: 'POST', headers: { authorization: `Bearer ${this.config.apiKey!}`, 'content-type': 'application/json' },
      body: data, length: data.length,
    }, budget ? { ...this.config, maxResponseBytes: budget.remaining } : this.config, signal);
    if (budget) budget.remaining -= bytes.length;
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
    // Codex upload defaults follow the signed PUT contract, including custom
    // storage domains. Explicit AWS/GCS signing keeps its own header contract.
    if (!usesAwsOrGcsSigning(url, headers) && !headers['x-ms-blob-type']) headers['x-ms-blob-type'] = 'BlockBlob';
    return { video_id: id, upload_url: url, upload_headers: headers };
  }

  async upload(file: FileIdentity, handle: FileHandle, ticket: Awaited<ReturnType<Gateway['create']>>, signal: AbortSignal): Promise<void> {
    const headers = { ...ticket.upload_headers };
    // Generate only for this actual PUT; preserve upstream values and do not
    // persist a generated request ID on a ticket that may outlive an attempt.
    if (!usesAwsOrGcsSigning(ticket.upload_url, headers) && !headers['x-ms-client-request-id']) headers['x-ms-client-request-id'] = randomUUID();
    await requestBytes(ticket.upload_url, {
      method: 'PUT', headers, body: originalBytes(file, handle, signal), length: file.size, storage: true,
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

  async read(id: string, options: ReadOptions, signal: AbortSignal, fits?: (content: MediaContent[]) => boolean): Promise<MediaContent[]> {
    const duration = options.end_seconds - options.start_seconds;
    const fps = options.fps ?? 1;
    const modalities = options.modalities ?? ['frames', 'audio'];
    if (!Number.isFinite(duration) || duration <= 0 || options.start_seconds < 0 || duration > this.config.maxClipSeconds)
      fail('Read a positive video segment within MAX_CLIP_SECONDS. Split longer videos into segments.');
    if (!Number.isFinite(fps) || fps <= 0 || fps > 30 || sampleCount(options.start_seconds, options.end_seconds, fps) > 60)
      fail('Use 0 < fps <= 30 and at most 60 requested frames per segment.');
    if (Object.keys(options).some(key => !['start_seconds', 'end_seconds', 'fps', 'resolution', 'modalities', 'cursor'].includes(key)))
      fail('Unsupported video read arguments. Use the returned next_call.');
    if (options.cursor !== undefined && !gatewayCursor(options.cursor))
      fail('Invalid gateway video cursor. Use only the vc_ token returned in next_call.');
    const { cursor: inputCursor, ...original } = options;
    const parameters = JSON.stringify([options.start_seconds, options.end_seconds, fps, options.resolution ?? null, modalities]);
    const audioKey = JSON.stringify([id, options.start_seconds, options.end_seconds, fps, options.resolution ?? null]);
    const prior = inputCursor ? this.continuations.get(inputCursor) : undefined;
    if (prior && (prior.videoId !== id || prior.parameters !== parameters))
      fail('Video cursor does not match the original read parameters. Follow next_call exactly.');
    // Sending a single-use supplement cursor may consume it even when the
    // response fails validation or cannot fit MCP output. Never advertise it
    // again through the shared track; only committed delivery adds a new token.
    if (inputCursor && prior?.audio.next?.cursor === inputCursor) prior.audio.next = undefined;
    const budget = { remaining: this.config.maxResponseBytes };
    const first = await this.readPage(id, options, signal, budget);
    let more = first.more;
    let nextCursor = first.nextCursor;
    const official = nextCursor !== undefined || inputCursor !== undefined;
    if (inputCursor) this.continuations.delete(inputCursor);
    let received = prior?.received ?? 0;
    let receivedKnown = prior?.receivedKnown ?? inputCursor === undefined;
    let lastTime = prior?.lastTime;
    const wantsFrames = modalities.includes('frames');
    const wantsAudio = modalities.includes('audio');
    const frames = first.content.filter(entry => entry.type === 'image').length;
    const pageAudio = first.content.some(entry => entry.type === 'audio');
    let hasAudio = first.page?.hasAudio ?? prior?.hasAudio;
    let audioStatus = first.page?.audioStatus;
    // Missing optional summaries (or not_requested on a mixed cursor page) do
    // not complete an earlier soundtrack todo. Only an explicit outcome does.
    if (audioStatus === undefined || (audioStatus === 'not_requested' && (prior?.audioStatus === 'pending' || prior?.audioStatus === 'unavailable')))
      audioStatus = prior?.audioStatus;
    if (hasAudio === false) audioStatus = undefined;
    const videoDuration = first.page?.metadata.video_duration_seconds;
    const frameEnd = typeof videoDuration === 'number' && Number.isFinite(videoDuration) && videoDuration >= 0
      ? Math.min(options.end_seconds, videoDuration) : prior?.frameEnd ?? options.end_seconds;
    // The soundtrack can outlast the visual track. Bound it by the original
    // request and known media EOF, never by video_duration_seconds.
    let audioEnd = prior?.audio.end ?? options.end_seconds;
    const requestedFrames = sampleCount(options.start_seconds, frameEnd, fps);
    const validationPage: VideoPage | undefined = first.page ?? (official ? {
      metadata: {}, more, frameCount: frames, window: [options.start_seconds, options.end_seconds],
      hasAudio: undefined, audioStatus: undefined,
    } : undefined);
    if (validationPage) {
      // Each call resumes on its requested time grid. Source-frame rounding
      // affects validation tolerance, never the next requested sample time.
      const grid = wantsFrames && (more || audioStatus === 'pending'
        || validationPage.metadata.timestamp_basis === 'research_fps_grid');
      // Official cursors keep the original request window. Remember the grid
      // offset across pages; after restart derive only the initial offset from
      // a source-frame label and still validate every subsequent sample.
      if (official && inputCursor && !receivedKnown) {
        const label = first.content.find(entry => entry.type === 'text' && /(-?\d{1,16}(?:\.\d{1,12})?)\s*(?:seconds?|secs?|s|秒)(?=[\s.。]|$)/i.test(entry.text));
        const match = label?.type === 'text' ? /(-?\d{1,16}(?:\.\d{1,12})?)\s*(?:seconds?|secs?|s|秒)(?=[\s.。]|$)/i.exec(label.text) : null;
        if (match) {
          received = Math.max(0, Math.round((Number(match[1]) - options.start_seconds) * fps));
          receivedKnown = true;
        }
      }
      const progress: VideoProgress | undefined = wantsFrames && (grid || official) && (!official || receivedKnown)
        ? { requestStart: official ? validationPage.window[0] : options.start_seconds, lastTime, received: official ? received : 0 } : undefined;
      validateVideoPage(validationPage, first.content, options, progress);
      if (official && progress) { received = progress.received; lastTime = progress.lastTime; }
      if (grid && !official && (frames > requestedFrames || (!more && frames !== requestedFrames)))
        fail('Video frame count does not cover the requested grid. Retry or request a shorter segment.');
    }
    if (official && !receivedKnown) received += frames;
    // Cursor support does not depend on the optional first JSON block. Counts
    // must still cover the same original grid when its offset is known.
    if (official && wantsFrames && receivedKnown
      && (received > requestedFrames || (!more && received !== requestedFrames)))
      fail('Video frame count does not cover the requested grid. Retry or request a shorter segment.');
    // Standalone audio todos may share coverage with exactly one matching
    // active chain. Independent reads of the same video never share by default.
    const matching = !wantsFrames && !inputCursor ? [...this.continuations.values()]
      .filter(state => state.audioKey === audioKey && state.frameRequest && state.audioStatus === 'pending'
        && state.expiresAt > Date.now() && !audioCovered(state.audio.ranges, [options.start_seconds, state.audio.end])) : [];
    const tracks = [...new Set(matching.map(state => state.audio))];
    const track: AudioTrack = prior?.audio ?? (tracks.length === 1 ? tracks[0]! : { ranges: [], end: audioEnd, next: undefined, unverified: false });
    audioEnd = Math.min(audioEnd, track.end);
    const window: AudioRange = [options.start_seconds, audioEnd];
    const previous = mergeAudioRanges(track.ranges);
    let separateNext = track.next?.cursor === inputCursor ? undefined : track.next;
    const select = (response: Awaited<ReturnType<Gateway['readPage']>>, read: ReadOptions,
      previous: AudioRange[], supplement = false) => {
      const duration = response.page?.metadata.duration_seconds;
      const end = typeof duration === 'number' && Number.isFinite(duration) && duration > options.start_seconds
        ? Math.min(audioEnd, duration) : audioEnd;
      const audio = response.content.filter(entry => entry.type === 'audio');
      const unlabeled = response.content.some((entry, index, content) => entry.type === 'audio'
        && (content[index - 1]?.type !== 'text' || !audioLabel((content[index - 1] as Extract<MediaContent, { type: 'text' }>).text)));
      // Only a terminal, single-block legacy response can prove an unlabeled
      // whole soundtrack. A repeated page window proves nothing about chunks.
      const whole = audio.length === 1 && unlabeled && !response.more && !read.cursor && Boolean(response.page);
      if (whole) validateAudioWindow(response.page!, { ...read, end_seconds: Math.min(read.end_seconds, end) });
      if (supplement && unlabeled && !response.page)
        fail('Audio coverage metadata is missing. Retry audio-only or request a shorter segment.');
      const selected = selectAudio(response.content, [read.start_seconds, Math.min(read.end_seconds, end)], previous, whole);
      // A failed supplement must not narrow the shared pending window.
      window[1] = audioEnd = end;
      return selected;
    };
    const selected = select(first, options, previous);
    const previouslyComplete = audioCovered(previous, window);
    if (hasAudio === false && previous.length)
      fail('Audio availability conflicts with already returned audio. Check the gateway.');
    if (wantsAudio && !pageAudio && first.page?.audioStatus === 'present' && hasAudio !== false && !previouslyComplete)
      fail('Audio was marked present but no audio was returned. Retry audio-only or request a shorter segment.');
    let ranges = selected.ranges;
    let unknownAudio = selected.unknown || track.unverified;
    const newUnknownAudio = selected.unknown && !track.unverified;
    let newAudio = selected.newAudio;
    let overlap = selected.overlap;
    let supplementContent: MediaContent[] = [];
    let supplementState: { token: string; options: ReadOptions } | undefined;
    let audioIssue: string | undefined;
    let audioUnavailable = wantsAudio && hasAudio !== false && audioStatus === 'unavailable';
    let supplementedSilence = false;
    // Keep the finite first-page pending supplement. Its own official cursor
    // remains a separate todo; do not mistake its first chunks for the full track.
    if (!inputCursor && wantsFrames && wantsAudio && !pageAudio && !previouslyComplete && hasAudio !== false
      && (audioStatus === 'pending' || (more && hasAudio === true))) {
      try {
        const audioOptions: ReadOptions = { ...original, modalities: ['audio'] };
        const audio = await this.readPage(id, audioOptions, signal, budget);
        if (audio.page) validateVideoPage(audio.page, audio.content, audioOptions);
        if (audio.content.some(entry => entry.type === 'audio')) {
          const addition = select(audio, audioOptions, ranges, true);
          supplementContent = addition.content;
          ranges = addition.ranges;
          unknownAudio ||= addition.unknown;
          newAudio ||= addition.newAudio;
          overlap ||= addition.overlap;
          audioStatus = audio.page?.audioStatus ?? 'present';
          audioUnavailable = false;
          if (audio.nextCursor) {
            separateNext = { ...audioOptions, cursor: audio.nextCursor };
            supplementState = { token: audio.nextCursor, options: audioOptions };
          }
        } else if (audio.page?.hasAudio === false) {
          hasAudio = false; supplementedSilence = true; audioStatus = undefined; audioUnavailable = false;
        } else if (audio.page?.audioStatus === 'pending') {
          // A validated pending page can establish EOF without delivering audio.
          select(audio, audioOptions, ranges, true);
          audioStatus = 'pending'; audioUnavailable = false;
        } else {
          audioStatus = audio.page?.audioStatus; audioUnavailable = true;
          audioIssue = 'Audio is unavailable or its availability is unknown. Do not repeat the same audio request; use a shorter original-window segment or check the gateway.';
        }
      } catch (error) {
        checkAbort(signal);
        if (error instanceof RemoteError && (error.code === 'video_expired' || error.status === 401 || error.status === 403)) throw error;
        audioIssue = `${safeMessage(error)} Read audio separately for the original window.`;
      }
    }
    if (!wantsFrames && nextCursor) separateNext = { ...original, cursor: nextCursor };
    let complete = audioCovered(ranges, window);
    // A delayed duplicate-only audio tail is harmless once all requested media
    // is already covered. Stop there instead of chasing redundant audio pages.
    if (official && more && selected.duplicates && complete
      && (!wantsFrames || (receivedKnown && received === requestedFrames))) {
      more = false; nextCursor = undefined;
    }
    // Once frames are complete, a duplicate-only main page cannot advance
    // its cursor. Keep its known audio gap or existing supplement cursor instead.
    if (official && more && wantsFrames && wantsAudio && !frames && selected.duplicates
      && !newAudio && !selected.unknown && receivedKnown && received === requestedFrames) {
      more = false; nextCursor = undefined;
    }
    // A supplement can lag behind chunks already delivered by the main
    // cursor. Its duplicate-only page hands off to a verified missing range,
    // rather than chasing another token that made no coverage progress.
    if (official && more && !wantsFrames && selected.duplicates && !newAudio && !selected.unknown && !complete) {
      more = false; nextCursor = undefined; separateNext = undefined;
    }
    if (official && more && !wantsFrames && !newAudio && !newUnknownAudio) {
      if (!complete && audioStatus === 'pending' && !unknownAudio) {
        nextCursor = undefined; separateNext = undefined;
      } else fail(unknownAudio ? 'Audio coverage metadata is missing for paginated audio. Request a shorter segment or check the gateway.'
        : 'Video pagination made no progress. Retry audio-only or request a shorter segment.');
    }
    if (official && more && wantsFrames && !frames && !newAudio && !newUnknownAudio)
      fail('Video pagination made no progress. Retry or request a shorter segment.');
    if (official && more && wantsFrames && !nextCursor && !receivedKnown)
      fail('Gateway cursor continuation is unavailable and its frame offset is unknown. Request a shorter segment.');
    const frameMore = wantsFrames && more && (official ? received : frames) < requestedFrames;
    if (!official && frameMore && (!frames || options.start_seconds + frames / fps >= options.end_seconds))
      fail('Video pagination made no progress. Retry or request a shorter segment.');
    if (more && wantsFrames && (official ? received : frames) >= requestedFrames && hasAudio === false && !supplementedSilence)
      fail('Video still reports more content after the requested frame count. Request a shorter segment or retry.');
    let audioPending = false;
    const build = (): MediaContent[] => {
      complete = audioCovered(ranges, window);
      if (complete || hasAudio === false) separateNext = undefined;
      const missing = missingAudioRanges(ranges, window);
      audioPending = wantsAudio && !complete && hasAudio !== false && (!audioUnavailable || ranges.length > 0 || Boolean(separateNext))
        && (ranges.length > 0 || unknownAudio || audioStatus === 'pending' || hasAudio === true || Boolean(audioIssue) || Boolean(separateNext));
      const onlyUnavailable = wantsAudio && !wantsFrames && !ranges.length && !unknownAudio
        && audioStatus !== 'pending' && !separateNext;
      const canRecover = audioPending && !onlyUnavailable && (!audioUnavailable || ranges.length > 0)
        && (!unknownAudio || ranges.length > 0 || Boolean(separateNext));
      const gap = missing[0];
      const audioNext = canRecover ? { video_id: id, ...(separateNext ?? {
        ...original, ...(ranges.length && gap ? { start_seconds: gap[0], end_seconds: gap[1] } : {}), modalities: ['audio'],
      }) } : null;
      const next = more && nextCursor ? { video_id: id, ...original, cursor: nextCursor }
        : frameMore ? { video_id: id, ...original, start_seconds: options.start_seconds + (official ? received : frames) / fps, modalities: ['frames'] }
        : audioNext;
      if (more && !next && !audioUnavailable && !onlyUnavailable && !complete && !unknownAudio && hasAudio !== false)
        fail('Video pagination made no progress. Retry audio-only or request a shorter segment.');
      const base = first.page ? JSON.parse(videoSummary(first.page, options, frames, false, hasAudio).text) as Record<string, unknown>
        : { window_seconds: [options.start_seconds, options.end_seconds], frame_count: frames };
      const summary: Record<string, unknown> = { ...base, video_id: id, has_more: Boolean(next), next_call: next };
      if (hasAudio !== undefined) summary.has_audio = hasAudio;
      if (nextCursor && more) {
        summary.next_cursor = nextCursor;
        summary.continuation_guidance = 'Follow next_call exactly with the original window, fps, resolution and modalities. Keep following official pages while frames or new audio ranges arrive; a page may contain audio only. Use each vc_ once; do not upload again.';
      }
      if (official) summary.pagination = nextCursor && more ? 'cursor' : more ? 'unavailable' : 'complete';
      if (wantsAudio && hasAudio !== false) {
        summary.audio_coverage = complete ? 'complete' : ranges.length ? 'partial' : 'unknown';
        summary.audio_ranges = ranges;
        if (!complete && ranges.length) summary.audio_missing_ranges = missing;
        if (unknownAudio && !complete) summary.audio_unverified = true;
        if (complete) summary.audio_status = 'present';
        else if (ranges.length || unknownAudio) summary.audio_status = 'partial';
        else if (audioStatus !== undefined && audioStatus !== 'present') summary.audio_status = audioStatus;
        if (previouslyComplete) summary.audio_already_returned = true;
        if (overlap) summary.audio_overlap = true;
      }
      if (audioNext) {
        summary.audio_next_call = audioNext;
        summary.audio_guidance = audioIssue ?? (separateNext ? 'Continue this separate audio cursor with its unchanged arguments; it shares coverage with this video chain. Prefer the main next_call while its official pages still advance.'
          : nextCursor && more ? 'Audio is partial or pending, not silent. Continue the official cursor; audio may arrive on the final page. Keep the uncovered-range audio todo if needed.'
          : 'Audio is partial or pending, not silent. Read the indicated uncovered original-window range; retry explicit pending audio at most three times, then use a shorter window.');
      } else if (unknownAudio && !complete)
        summary.audio_guidance = 'Audio blocks were returned unchanged, but their time coverage is unknown. Do not assume the soundtrack is complete; use a gateway with audio time labels or request shorter audio windows.';
      else if ((audioUnavailable || onlyUnavailable) && !complete && hasAudio !== false)
        summary.audio_guidance = audioIssue ?? 'Audio is unavailable or its availability is unknown, not silent. Do not repeat the same request; use a shorter audio window or check the gateway.';
      else if (audioIssue && !complete) summary.audio_guidance = audioIssue;
      return [{ type: 'text', text: JSON.stringify(summary) }, ...selected.content, ...supplementContent];
    };
    let content = build();
    if (supplementContent.length && (content.length > 128 || (fits && !fits(content)))) {
      supplementContent = []; ranges = selected.ranges; unknownAudio = selected.unknown || track.unverified;
      newAudio = selected.newAudio; overlap = selected.overlap;
      if (supplementState) { separateNext = undefined; supplementState = undefined; }
      audioUnavailable = false;
      audioIssue = 'Full-window audio does not fit with this frame page. Read audio separately; shorten its window if needed.';
      content = build();
    }
    if (content.length > 128) fail('Video content exceeds 128 blocks. Request a shorter segment.');
    checkAbort(signal);
    if (official && more && wantsFrames && !frames && !newAudio && !newUnknownAudio)
      fail('Video pagination made no progress. Retry or request a shorter segment.');
    const upstreamAudioPending = frames > 0 && wantsAudio && first.page?.audioStatus === 'pending';
    if (official && more && wantsFrames && receivedKnown && received >= requestedFrames
      && !audioPending && !newAudio && !unknownAudio && !upstreamAudioPending)
      fail('Video still reports more content after the requested frame count. Request a shorter segment or retry.');
    // Commit delivery facts only after a usable MCP result fits its budget.
    if (!fits || fits(content)) {
      track.ranges = ranges;
      track.end = audioEnd;
      track.unverified = unknownAudio && !complete;
      track.next = complete || hasAudio === false ? undefined : separateNext;
      const now = Date.now();
      for (const [token, state] of this.continuations) if (state.expiresAt <= now) this.continuations.delete(token);
      const remember = (token: string, read: ReadOptions, frameCount: number, known: boolean, time: number | undefined) => {
        while (this.continuations.size >= 256) this.continuations.delete(this.continuations.keys().next().value!);
        this.continuations.set(token, { videoId: id,
          parameters: JSON.stringify([read.start_seconds, read.end_seconds, read.fps ?? 1, read.resolution ?? null, read.modalities ?? ['frames', 'audio']]),
          audioKey, received: frameCount, receivedKnown: known, lastTime: time, audio: track, frameRequest: (read.modalities ?? ['frames', 'audio']).includes('frames'),
          hasAudio, audioStatus: complete ? 'present' : audioUnavailable ? 'unavailable' : audioPending ? 'pending' : undefined,
          frameEnd, expiresAt: now + 3_600_000 });
      };
      if (nextCursor && more) remember(nextCursor, options, received, receivedKnown, lastTime);
      if (supplementState && !complete) remember(supplementState.token, supplementState.options, 0, true, undefined);
    }
    return content;
  }

  private async readPage(id: string, options: ReadOptions, signal: AbortSignal, budget: { remaining: number }) {
    checkAbort(signal);
    const modalities = options.modalities ?? ['frames', 'audio'];
    let result: Record<string, unknown>;
    try { result = await this.post(this.config.readPath, { ...options, modalities }, signal, id, budget); }
    catch (error) {
      if (error instanceof RemoteError && error.code === 'video_expired') throw error;
      if (error instanceof ResponseLimitError || (error instanceof RemoteError && (error.status === 413 || error.code === 'video_media_limit_exceeded')))
        throw new RecoverableError(`${safeMessage(error)} Reuse video_id ${videoId(id)} with a shorter window, lower fps or resolution, or separate audio. Do not upload again.`);
      throw error;
    }
    if (videoId(result.video_id) !== id || !Array.isArray(result.content) || result.content.length > 128)
      fail('Invalid gateway media response.');
    if (result.has_more !== undefined && typeof result.has_more !== 'boolean')
      fail('Invalid gateway pagination response. Retry with the same video ID or a shorter segment.');
    let nextCursor: string | undefined;
    if (result.next_cursor !== undefined && result.next_cursor !== null) {
      if (!gatewayCursor(result.next_cursor) || result.has_more !== true || result.next_cursor === options.cursor)
        fail('Invalid gateway pagination response. Use only the returned gateway video cursor.');
      nextCursor = result.next_cursor;
    }
    const first = result.content[0];
    const page = first && typeof first === 'object' && first.type === 'text' && typeof first.text === 'string' && first.text.length <= 262_144
      ? videoPage(first.text) : undefined;
    if (page) {
      if (typeof result.has_more === 'boolean') page.more = result.has_more;
      safeText(JSON.stringify(page.metadata));
    }
    let frames = 0;
    const content = (page ? result.content.slice(1) : result.content).map((value): MediaContent => {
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
    if (page?.hasAudio === false && content.some(entry => entry.type === 'audio'))
      fail('Video audio metadata is inconsistent. Retry or request a shorter segment.');
    return { content, page, nextCursor, more: typeof result.has_more === 'boolean' ? result.has_more : page?.more ?? false };
  }
}
