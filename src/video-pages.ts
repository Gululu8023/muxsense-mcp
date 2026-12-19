import { fail } from './errors.js';
import type { MediaContent, ReadOptions } from './gateway.js';

export interface VideoPage {
  metadata: Record<string, unknown>;
  more: boolean;
  frameCount: number;
  window: [number, number];
  hasAudio: boolean | undefined;
  audioStatus: 'pending' | 'present' | 'not_requested' | 'unavailable' | undefined;
}

export function videoPage(text: string): VideoPage | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return undefined; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('next_cursor' in parsed || ('window_seconds' in parsed && 'frame_count' in parsed && 'audio_status' in parsed))) return undefined;
  const value = parsed as Record<string, unknown>;
  const window = value.window_seconds;
  if (!Array.isArray(window) || window.length !== 2 || !window.every(time => typeof time === 'number' && Number.isFinite(time))
    || window[0] < 0 || window[1] <= window[0]
    || typeof value.frame_count !== 'number' || !Number.isSafeInteger(value.frame_count) || value.frame_count < 0 || value.frame_count > 60
    || (value.next_cursor !== undefined && value.next_cursor !== null && typeof value.next_cursor !== 'string')
    || typeof value.audio_status !== 'string'
    || (value.has_audio !== undefined && typeof value.has_audio !== 'boolean'))
    fail('Invalid video pagination metadata. Retry or request a shorter segment.');
  // Embedded legacy upstream cursors only indicate remaining work. Remove them
  // before text validation; only a top-level vc_ gateway token may be resumed.
  const metadata = { ...value };
  delete metadata.next_cursor;
  return {
    metadata, more: typeof value.next_cursor === 'string' && value.next_cursor.length > 0,
    frameCount: value.frame_count, window: [window[0], window[1]],
    hasAudio: typeof value.has_audio === 'boolean' ? value.has_audio : undefined,
    audioStatus: value.audio_status === 'pending' || value.audio_status === 'present' || value.audio_status === 'not_requested' || value.audio_status === 'unavailable'
      ? value.audio_status : undefined,
  };
}

export interface VideoProgress {
  requestStart: number;
  lastTime: number | undefined;
  received: number;
}

export function sampleCount(start: number, end: number, fps: number): number {
  if (end <= start) return 0;
  const samples = (end - start) * fps;
  const nearest = Math.round(samples);
  // Subtracting large timestamps loses precision before scaling by fps.
  // Snap only integer-adjacent roundoff; other fractional counts still round up.
  const roundoff = Number.EPSILON * Math.max(1, Math.abs(samples), Math.abs(start) * fps, Math.abs(end) * fps) * 8;
  return Math.max(1, Math.ceil(nearest > 0 && Math.abs(samples - nearest) <= roundoff ? nearest : samples));
}

export function validateVideoPage(page: VideoPage, content: MediaContent[], options: ReadOptions, progress?: VideoProgress): number {
  const sourceFps = page.metadata.source_fps;
  // Source-frame rounding is allowed only as alignment tolerance. Continuation
  // still uses the original requested fps and cumulative received frame count.
  const alignment = progress ? Math.max(0.000001, Math.min(1 / (options.fps ?? 1),
    typeof sourceFps === 'number' && Number.isFinite(sourceFps) && sourceFps > 0 ? 1 / sourceFps : 0.5 / (options.fps ?? 1))) : 0.000001;
  if (page.window[0] < options.start_seconds - alignment || page.window[1] > options.end_seconds + alignment
    || (progress && Math.abs(page.window[0] - progress.requestStart) > alignment))
    fail('Video page does not match the requested window. Retry or request a shorter segment.');
  let frames = 0;
  for (let index = 0; index < content.length; index++) {
    if (content[index]!.type !== 'image') continue;
    if (progress) {
      const label = content[index - 1];
      // Human-readable labels are optional and not tied to English wording.
      // If a seconds label exists, also detect a missing interior grid sample
      // while allowing the already observed source-frame alignment error.
      const match = label?.type === 'text' ? /(-?\d{1,16}(?:\.\d{1,12})?)\s*(?:seconds?|secs?|s|秒)(?=[\s.。]|$)/i.exec(label.text) : null;
      if (match) {
        const time = Number(match[1]);
        const expected = options.start_seconds + progress.received / (options.fps ?? 1);
        const roundoff = Number.EPSILON * Math.max(1, Math.abs(time), Math.abs(expected)) * 8;
        if (Math.abs(time - expected) > alignment + roundoff || time < Math.max(0, options.start_seconds - alignment) - roundoff || time > options.end_seconds + alignment
          || (progress.lastTime !== undefined && time <= progress.lastTime + roundoff))
          fail('Video frames skip, repeat or leave the requested grid. Retry or request a shorter segment.');
        progress.lastTime = time;
      }
      progress.received++;
    }
    frames++;
  }
  if (frames !== page.frameCount) fail('Video page frame count is inconsistent. Retry or request a shorter segment.');
  return frames;
}

export function validateAudioWindow(page: VideoPage, options: ReadOptions, frameContinuation = false): void {
  // Used only for the terminal single-block legacy compatibility path.
  // Paginated audio coverage comes from each adjacent Audio time label.
  if (page.window[0] > options.start_seconds + 0.000001 || page.window[1] < options.end_seconds - 0.000001
    || (page.more && !frameContinuation))
    fail('Audio covers only part of the window. Request a shorter segment or retry audio-only.');
}

export type AudioRange = [number, number];

// Official labels are rounded to milliseconds; merge only that formatting
// tolerance plus numeric roundoff, never a whole audio chunk or frame interval.
function audioTolerance(...times: number[]): number {
  return 0.001 + Number.EPSILON * Math.max(1, ...times.map(Math.abs)) * 8;
}

export function audioLabel(text: string): AudioRange | undefined {
  if (!/^Audio\s*\[/i.test(text.trim())) return undefined;
  const number = '([+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)';
  const match = new RegExp(`^Audio\\s*\\[\\s*${number}s\\s*,\\s*${number}s\\s*[\\]\\)]\\.?$`, 'i').exec(text.trim());
  if (!match) fail('Invalid audio time label. Request a shorter segment or check the gateway.');
  const range: AudioRange = [Number(match[1]), Number(match[2])];
  if (!range.every(Number.isFinite) || range[0] < 0 || range[1] <= range[0])
    fail('Invalid audio time range. Request a shorter segment or check the gateway.');
  return range;
}

export function mergeAudioRanges(ranges: AudioRange[]): AudioRange[] {
  const result: AudioRange[] = [];
  for (const range of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && range[0] <= last[1] + audioTolerance(...last, ...range)) last[1] = Math.max(last[1], range[1]);
    else result.push([...range]);
  }
  if (result.length > 256) fail('Too many disjoint audio ranges. Request a shorter segment.');
  return result;
}

export function audioCovered(ranges: AudioRange[], range: AudioRange): boolean {
  return ranges.some(covered => covered[0] <= range[0] + audioTolerance(...range, ...covered)
    && covered[1] >= range[1] - audioTolerance(...range, ...covered));
}

export function missingAudioRanges(ranges: AudioRange[], window: AudioRange): AudioRange[] {
  const missing: AudioRange[] = [];
  let start = window[0];
  for (const range of mergeAudioRanges(ranges)) {
    if (range[1] <= start) continue;
    if (range[0] > start + audioTolerance(start, range[0])) missing.push([start, Math.min(range[0], window[1])]);
    start = Math.max(start, range[1]);
    if (start >= window[1] - audioTolerance(...window)) return missing;
  }
  if (start < window[1] - audioTolerance(...window)) missing.push([start, window[1]]);
  return missing;
}

export function selectAudio(content: MediaContent[], window: AudioRange, previous: AudioRange[], wholeUnlabeled = false) {
  let ranges = mergeAudioRanges(previous);
  const remove = new Set<number>();
  let newAudio = false;
  let unknown = false;
  let duplicates = false;
  let overlap = false;
  for (let index = 0; index < content.length; index++) {
    if (content[index]!.type !== 'audio') continue;
    const label = content[index - 1];
    let range = label?.type === 'text' ? audioLabel(label.text) : undefined;
    if (range && (range[0] < window[0] - audioTolerance(...window, ...range)
      || range[1] > window[1] + audioTolerance(...window, ...range)))
      fail('Audio time range leaves the requested window. Request a shorter segment or check the gateway.');
    if (!range && wholeUnlabeled && content.filter(entry => entry.type === 'audio').length === 1) range = [...window];
    if ((range && audioCovered(ranges, range)) || (!range && audioCovered(ranges, window))) {
      remove.add(index);
      if (label?.type === 'text' && audioLabel(label.text)) remove.add(index - 1);
      duplicates = true;
      continue;
    }
    if (range) {
      overlap ||= ranges.some(previous => previous[0] < range[1] - audioTolerance(...range)
        && previous[1] > range[0] + audioTolerance(...range));
      ranges = mergeAudioRanges([...ranges, range]);
      newAudio = true;
    } else unknown = true;
  }
  return { content: content.filter((_, index) => !remove.has(index)), ranges, newAudio, unknown, duplicates, overlap };
}

export function videoSummary(page: VideoPage, options: ReadOptions, frames: number, returnedAudio: boolean, hasAudio: boolean | undefined): Extract<MediaContent, { type: 'text' }> {
  const summary: Record<string, unknown> = {};
  for (const key of ['duration_seconds', 'video_duration_seconds', 'width', 'height', 'source_fps']) {
    const value = page.metadata[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) summary[key] = value;
  }
  if (hasAudio !== undefined) summary.has_audio = hasAudio;
  summary.window_seconds = [options.start_seconds, options.end_seconds];
  summary.frame_count = frames;
  if (returnedAudio) summary.audio_status = 'present';
  if (page.metadata.timestamp_basis === 'research_fps_grid') summary.timestamp_basis = 'research_fps_grid';
  return { type: 'text', text: JSON.stringify(summary) };
}
