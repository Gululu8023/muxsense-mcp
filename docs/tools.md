# MuxSense tools and gateway API

[简体中文](tools.zh-CN.md) · [Quick start](../README.md) · [Configuration](configuration.md) · [GitHub](https://github.com/Gululu8023/muxsense-mcp)

MuxSense follows the [MuxRelay video API](https://github.com/Gululu8023/muxrelay/blob/main/docs/api.md#video-media-api). The first three sections describe MCP calls. The [gateway contract](#gateway-contract) covers the HTTP requests made by MuxSense. The gateway enforces access and selects an eligible upstream account.

## `audio_read`

Always registered, even without gateway settings.

```json
{"path":"/absolute/path/recording.wav"}
```

`path` is required. Optional `mime_type` must be a supported audio MIME. Supported mappings include `.wav` → `audio/wav`, `.mp3` → `audio/mpeg`, `.flac` → `audio/flac`, `.ogg` → `audio/ogg`, `.aac` → `audio/aac`, `.m4a` → `audio/mp4`, `.webm` → `audio/webm`. Explicit MIME permits another extension but does not bypass the signature check. MP4/MOV must have an `ftyp` header. Container checks do not guarantee codec compatibility. The host/model decides whether it can decode the original codec.

User confirmation must acknowledge path, size, and disclosure to the connected MCP client and its selected model/provider. The tool returns the following MCP content without contacting the gateway.

```json
{"content":[{"type":"audio","mimeType":"audio/wav","data":"<raw Base64>"}]}
```

Before confirmation or content reads, MuxSense checks the exact Base64 length plus MIME and the full JSON-RPC result/envelope/request ID/newline against `MAX_MCP_OUTPUT_BYTES`. Oversized files are rejected without truncation, re-encoding or FFmpeg. Accepted files are returned whole without transcription or splitting. Client message limits and model duration limits still apply.

## `video_get_metadata`

Set both gateway variables to enable video. Start an upload with an absolute path.

```json
{"path":"/absolute/path/video.mp4"}
```

The optional `mime_type` accepts `video/mp4` (`.mp4`), `video/quicktime` (`.mov`), `video/webm` (`.webm`), or `video/x-matroska` (`.mkv`). Exactly one of `path` and `video_id` is required. `mime_type` only applies to `path`. Use a regular local file. Symbolic links, UNC/device paths, Windows alternate streams, reserved Windows device names, directories, empty files and oversized files are refused. Paths must be absolute. Windows requires an explicit drive-letter absolute path. The same path policy applies to audio. Lexical checks run before filesystem access and are repeated on the canonical path.

One prompt authorizes both sending the filename, size, and MIME type to the configured gateway and uploading the original video to its designated signed storage. It shows the complete local path, format and size without URLs, domains, signing data or resource IDs, and states that later content goes to the current client and model. The response must contain `action: "accept"` and `approve: true`. Approval cannot be supplied by a tool argument or reused across calls. No gateway request or file-content read occurs before approval. The file is never transcoded.

MuxSense creates the resource, streams the file to signed storage with PUT, then polls the gateway. MCP text contains a JSON object with the video ID, status and available metadata. Missing fields stay absent. MuxSense accepts finite nonnegative `duration`/`duration_seconds`, finite positive `fps`/`frame_rate`, positive integer `width`/`height`/`audio_channels`/`sample_rate`, boolean `has_audio`, and `format`/`mime_type` strings of 1–64 ASCII alphanumeric/`/_-.` characters. Integers must also be representable exactly as JavaScript safe integers. Objects, arrays, links, source references and signing fields are omitted.

```json
{"content":[{"type":"text","text":"{\"video_id\":\"video_0123456789abcdef0123456789abcdef\",\"status\":\"ready\",\"metadata\":{\"duration_seconds\":20}}"}]}
```

To resume a processing upload or retry a completion request, pass the returned ID as the only argument.

```json
{"video_id":"video_0123456789abcdef0123456789abcdef"}
```

This performs no local file access or PUT and needs no file confirmation. IDs are opaque safe path segments (`[A-Za-z0-9_-]`, 1–128 characters). Compatibility does not depend on MuxRelay's particular `video_` + 32 hex format. Access is enforced by the configured gateway key. MuxRelay binds each ID to its original Client Key and OAuth account for one hour from creation. Polling does not extend the lifetime.

## `video_view`

Once the video is `ready`, request a segment using the same gateway and key. The tool reads the existing resource without opening the local file.

```json
{
  "video_id":"video_0123456789abcdef0123456789abcdef",
  "start_seconds":0,
  "end_seconds":20,
  "fps":2,
  "resolution":720,
  "modalities":["frames","audio"]
}
```

- `start_seconds` is finite and nonnegative. `end_seconds` is finite and greater than start. Segment duration cannot exceed `MAX_CLIP_SECONDS` (maximum 60).
- `fps` is optional, finite, `0 < fps <= 30`. When supplied, `ceil(duration * fps)` must not exceed 60. Returned content is also capped at 60 image frames, including when fps was omitted.
- `resolution` accepts an integer 1–4096, or a 1–32 character upstream enum containing ASCII letters, digits, `_` or `-`. The gateway determines the default resolution and frame rate.
- `cursor` is optional and accepts only the opaque `vc_` token in the returned `next_call`. Keep the original window, fps, resolution and modalities unchanged, including modality order. Each gateway cursor is single-use.
- `modalities` is optional, defaults to `["frames","audio"]`, and accepts a nonempty array of `"frames"` and/or `"audio"` without duplicates. Use `["audio"]` for soundtrack only, or `["frames"]` for pictures only. Gateway media outside the requested modalities is rejected.
- The adapter returns only MCP `text`, `image`, and `audio` blocks, with raw inline Base64 for media. It never returns media URLs, embedded resources, or resource links. Unsupported MIME/encoding/content and over-limit output fail the call.
- Gateway text containing explicit links, signed information, Bearer values or source-reference fields is rejected with a generic error. JSON is inspected structurally, including nested objects/arrays, escaped keys, serialized JSON strings and JSON fragments in prose. Decoding work is bounded. Ordinary timecodes and segment descriptions are preserved.
- Image formats include JPEG, PNG, WebP, and GIF. Audio uses the MIME types listed under `audio_read`. A maximum of 128 content blocks and 262144 characters per text block supplements the response-byte bound.

Every call returns **one media page**, possibly containing only audio, preceded by JSON metadata with `has_more` and `next_call` (the exact next `video_view` arguments, or null). Frame and audio time labels remain in order. For complete analysis follow `next_call` until `has_more=false`; stopping early is allowed. Reuse the same ID without uploading again.

With current gateways, `next_cursor` and `next_call` resume the official page using the **unchanged original arguments**, including modalities. The first summary includes continuation guidance. Only a top-level gateway `vc_` token is accepted; raw upstream cursors never cross the gateway. A cursor is bound to the client key, video, OAuth identity and original parameters, expires no later than the video, and is consumed once before sending upstream. Authentication, expired/consumed cursor and parameter errors remain errors; they never silently restart page one.

If a gateway is older or explicitly provides no usable cursor, continuation uses the requested start + cumulative received-frame-count / (fps or 1), preserving the end, fps and resolution and requesting frames only. Embedded legacy `next_cursor` values are removed before text validation and used only as boolean hints. Nested JSON and prose cursor assignments remain rejected. Both paths retain source-frame alignment and floating-point tolerance while detecting skipped/repeated samples and stalled pages.

Official audio is paged independently of the frame count. A 60-second window can return 5 frames plus audio `[0,30)`, then 5 frames plus `[30,50)`, then no frames plus `[50,60)`. Keep following `next_call` while frames **or audio** advance; completing the frames does not complete a mixed read. Audio-only tools also follow official cursors one page at a time.

Each audio block's immediately preceding `Audio [0.000s, 10.000s]` text identifies its absolute time range; a right-open `)` is also accepted. The page's `window_seconds` repeats the requested window and does not prove audio coverage. The adapter tracks the union of actually returned intervals per active chain, with millisecond label-rounding tolerance. The first JSON block reports `audio_coverage` (`complete`, `partial`, or `unknown`), cumulative `audio_ranges`, and all `audio_missing_ranges` when known. `audio_status: "partial"` means returned audio does not yet cover the window. A final gateway page with a gap keeps an explicit audio todo instead of claiming completion.

Frame counts stop at the requested end or a valid `video_duration_seconds`, whichever comes first. Audio validation and coverage use the original requested window, capped only by a reliable `duration_seconds` media EOF beyond its start. A shorter visual track never cuts off or completes the soundtrack. Known audio bounds stay with cursor and shared supplement progress when later pages omit summaries. EOF metadata cannot enlarge the request or replace the returned audio intervals as coverage evidence; audio labels retain the same 1 ms tolerance.

New chunks are returned byte-for-byte, in their original order. A block already fully covered is omitted together with only its adjacent explicit audio label; unrelated descriptions remain. A partly overlapping block still contains new audio, so it is returned whole and marked `audio_overlap` rather than trimmed or silently dropped. Out-of-order chunks contribute their actual intervals. No local transcription, decoding, concatenation or re-encoding occurs.

The first pending mixed page may make **one** original-window audio-only supplement, never another frame-page fetch. The supplement can itself be paginated: its exact `audio_next_call`, including its own `vc_` token, remains visible. It shares coverage only with the matching active mixed chain; independent audio-only reads start fresh, and ambiguous independent chains are not linked. Continue the main cursor while it advances. If frames finish and a main page only repeats covered chunks, the summary hands off to the retained supplement cursor or the first missing range instead of following a stalled main cursor. If a supplement page only repeats audio already received from the main chain, it hands off to the first uncovered range rather than following its stalled token. A supplement token is detached from the shared todo before sending; a timeout, invalid response or output overflow cannot advertise that possibly consumed token again. Recovery uses only ranges actually delivered. All missing ranges remain listed. A shorter recovery call describes its own window: retain the original missing-range list and complete every gap; that shorter call finishing does not certify the larger original window. A complete soundtrack already obtained by supplementation is not sent again on late mixed pages.

Pending means unknown, never silence. Audio that cannot fit alongside frames becomes a separate todo without being marked delivered. Audio-only pending reads do not automatically chase empty cursors: retry the visible pending todo at most three times, then shorten the window. Unavailable audio returns guidance instead of an identical retry. `video_expired` and HTTP 401/403 from a supplement are terminal errors. On the time fallback path, keep the original audio todo while continuing frames-only tail windows.

For old gateways without audio labels, a terminal single block with valid whole-window metadata retains the complete-track compatibility path. Multiple unlabeled blocks are all preserved; they never cause the first block to hide the rest. Unverifiable audio is explicitly marked `audio_coverage: "unknown"` and `audio_unverified`, with guidance to avoid assuming completeness. Repeated paginated audio without labels cannot prove new coverage and fails safely instead of looping. Use shorter windows or a gateway that supplies audio time labels.

For example, both current and old gateways may return `[0,7.792)` at 2 fps as 5+5+5+1 frames over four MCP calls, with the original-window soundtrack returned once on the first call. No call automatically merges all pages. Gateways without pagination still make one request and preserve their original blocks behind the required JSON summary.

`MAX_RESPONSE_BYTES` bounds the frame-page request and any supplement together; `MAX_MCP_OUTPUT_BYTES` independently bounds the complete final UTF-8 JSON-RPC response including ID, envelope and newline. The page is capped at 60 images and the final result at 128 blocks. An oversized video result gives recoverable guidance: keep the ID, use a shorter window/lower fps or resolution, or separate audio. Long videos require consecutive windows; MuxSense never enlarges a requested window or decodes media locally.

## Gateway contract

All three gateway operations are **POST**, authenticated by `Authorization: Bearer <GATEWAY_API_KEY>`, rooted under the configured base prefix. Default routes below assume a base URL ending in `/v1`. Use JSON for all three requests. Replace example IDs with the actual ID returned by the gateway.

### Create a video

`POST /v1/media/videos` uses `VIDEO_CREATE_PATH`.

```json
{"filename":"video.mp4","size_bytes":12345,"mime_type":"video/mp4","model":"gpt-6.3-astra"}
```

```json
{"video_id":"video_0123456789abcdef0123456789abcdef","upload_url":"https://storage.example/signed-upload","upload_headers":{"content-type":"video/mp4"}}
```

The original file is then sent once via bounded streaming **PUT** to `upload_url`, using the approved signing headers, any required Codex default headers, and an exact `Content-Length`. Redirects fail. MuxSense keeps the signed URL out of MCP results and logs.

### Confirm upload or query status

`POST /v1/media/videos/{video_id}/complete` uses `VIDEO_COMPLETE_PATH` and an empty JSON object (`{}`) as its body. The two examples show consecutive responses.

```json
{"video_id":"video_0123456789abcdef0123456789abcdef","status":"processing"}
```

```json
{"video_id":"video_0123456789abcdef0123456789abcdef","status":"ready","metadata":{"duration_seconds":20}}
```

Status is exactly `processing`, `ready`, `failed`, or `expired`. The field `metadata` is optional and, when present, an object. The gateway must make completion safe to repeat and expose processing status on this route. Response ID must match the requested ID. This adapter does not guess alternate endpoints or unofficial metadata fields.

### Read a segment

`POST /v1/media/videos/{video_id}/read` uses `VIDEO_READ_PATH`.

```json
{"start_seconds":0,"end_seconds":20,"fps":2,"resolution":720,"modalities":["frames","audio"]}
```

```json
{"video_id":"video_0123456789abcdef0123456789abcdef","has_more":false,"content":[{"type":"text","text":"Gateway-provided text"},{"type":"image","mimeType":"image/jpeg","data":"<raw Base64>"},{"type":"audio","mimeType":"audio/wav","data":"<raw Base64>"}]}
```

Current gateways return top-level `has_more` and `next_cursor` (`vc_` token or null) beside `video_id` and `content`. Continue using the same original read arguments plus `cursor: next_cursor`. The first content JSON may contain frame/audio metadata, but must not contain an upstream cursor. MuxSense rejects raw, conflicting and immediately repeated tokens. Old gateways without a usable top-level cursor retain time continuation; embedded legacy cursors are removed before text validation/output and never forwarded.

No data-URL prefix is accepted. The response must include the requested `video_id` and an ordered `content` array. The `status` field belongs to the completion response. HTTP errors, redirects, malformed JSON, unsafe upload destinations/headers and oversized responses are rejected with sanitized errors. Error envelopes are capped at 64 KiB. Only the fixed `error.code` values `video_expired`, `video_not_ready`, `video_media_limit_exceeded`, `video_cursor_invalid`, and `video_cursor_parameters_mismatch` are retained, never arbitrary upstream messages. HTTP 413, `video_media_limit_exceeded` and a read exceeding `MAX_RESPONSE_BYTES` preserve the video ID with recoverable shorter-window/lower-fps-or-resolution/separate-audio guidance; they do not require another upload. The gateway must enforce video access, readiness, audio duration, expiry and the requested time window. The adapter checks request bounds and the returned frame count but does not locally infer the duration of returned audio.

## Recovery

| Outcome | Next action |
| --- | --- |
| User decline/cancel/unavailable form | No file bytes were read or uploaded and no gateway or storage request was made. Start again only when the user intends to confirm. |
| File changed after consent or during transfer | MuxSense stops without confirming the changed file. Keep the source stable, inspect gateway state if a PUT started, then obtain fresh approval before a new upload. Already sent bytes cannot be recalled. |
| `processing` | Keep `video_id`. Call metadata with only that ID. No reupload. |
| Complete timeout/network error, HTTP 408/429/5xx | Error includes a safe resumable `video_id` after successful PUT. Retry only completion with that ID. |
| Complete HTTP `video_expired` | The tool returns `expired` and stops polling. Other nontransient HTTP/protocol failures require checking gateway configuration/state and are not automatically retried. |
| PUT failed/lost response | Upload outcome can be uncertain. No automatic retry. Inspect the gateway before authorizing a new upload. |
| `failed` or `expired` | Official terminal state is returned with `isError:true`. Check the gateway. Only start another upload after fresh human confirmation. |
| Read `video_expired`, including during a soundtrack supplement | Stop; do not retry the same ID. Obtain fresh human confirmation before any new upload. |
| Cursor continuation times out, fails or its response is lost | The gateway may already have consumed that cursor. Never replay it, restart page one automatically, or upload again. Keep the same video ID; after checking the error, explicitly start a new shorter time window from the last validated frame progress, without a cursor. Authentication errors require fixing access first. |
| Read fails or returns too many frames | No file upload occurs. Check readiness/settings and request a smaller segment if appropriate. |

Cursor progress and delivered audio intervals are bounded in-memory state (up to 256 next-page tokens, one hour), not a persistent session. After a process restart, gateway cursors remain valid until their gateway expiry; frame offsets can be recovered from time labels, but prior interval coverage is lost. The client must retain audio time labels and outstanding todos, and avoid forwarding already received intervals twice. The server keeps tool state in memory. No local consent survives a call, and no job index is persisted. Keep returned IDs in the host if continued polling is needed. Interrupting/cancelling a call aborts its HTTP/file loop and elicitation. Remote uploads or already-triggered processing may continue independently on the gateway.
