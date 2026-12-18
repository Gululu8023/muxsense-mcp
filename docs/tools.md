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

MuxSense returns the whole file without transcription or splitting. Client message limits and model duration limits still apply.

## `video_get_metadata`

Set both gateway variables to enable video. Start an upload with an absolute path.

```json
{"path":"/absolute/path/video.mp4"}
```

The optional `mime_type` accepts `video/mp4` (`.mp4`), `video/quicktime` (`.mov`), `video/webm` (`.webm`), or `video/x-matroska` (`.mkv`). Exactly one of `path` and `video_id` is required. `mime_type` only applies to `path`. Use a regular local file. Symbolic links, UNC/device paths, Windows alternate streams, reserved Windows device names, directories, empty files and oversized files are refused. Paths must be absolute. Windows requires an explicit drive-letter absolute path. The same path policy applies to audio. Lexical checks run before filesystem access and are repeated on the canonical path.

The first prompt asks permission to send the filename, size, and MIME type to the gateway for an upload ticket. The second confirms that original bytes may go to the returned storage origin. Both require `action: "accept"` and `approve: true` in the form response. Approval cannot be supplied by a tool argument or reused across calls. File bytes are first read after the second approval. The file is never transcoded.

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
- `modalities` is optional, defaults to `["frames","audio"]`, and accepts a nonempty array of `"frames"` and/or `"audio"` without duplicates. Use `["audio"]` for soundtrack only, or `["frames"]` for pictures only. Gateway media outside the requested modalities is rejected.
- The adapter returns only MCP `text`, `image`, and `audio` blocks, with raw inline Base64 for media. It never returns media URLs, embedded resources, or resource links. Unsupported MIME/encoding/content and over-limit output fail the call.
- Gateway text containing explicit links, signed information, Bearer values or source-reference fields is rejected with a generic error. JSON is inspected structurally, including nested objects/arrays, escaped keys, serialized JSON strings and JSON fragments in prose. Decoding work is bounded. Ordinary timecodes and segment descriptions are preserved.
- Image formats include JPEG, PNG, WebP, and GIF. Audio uses the MIME types listed under `audio_read`. A maximum of 128 content blocks and 262144 characters per text block supplements the response-byte bound.

Long videos should be read as smaller consecutive segments. There is no automatic larger request, smaller-segment retry, sampling, or local decoding.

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

The original file is then sent once via bounded streaming **PUT** to `upload_url`, using only the approved signing headers and an exact `Content-Length`. Redirects fail. MuxSense keeps the signed URL out of MCP results and logs.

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
{"video_id":"video_0123456789abcdef0123456789abcdef","content":[{"type":"text","text":"Gateway-provided text"},{"type":"image","mimeType":"image/jpeg","data":"<raw Base64>"},{"type":"audio","mimeType":"audio/wav","data":"<raw Base64>"}]}
```

No data-URL prefix is accepted. The response must include the requested `video_id` and an ordered `content` array. The `status` field belongs to the completion response. HTTP errors, redirects, malformed JSON, unsafe upload destinations/headers and oversized responses are rejected with sanitized errors. Error envelopes are capped at 64 KiB. Only the known `error.code` values `video_expired` and `video_not_ready` are retained, never arbitrary upstream messages. The gateway must enforce video access, readiness, audio duration, expiry and the requested time window. The adapter checks request bounds and the returned frame count but does not locally infer the duration of returned audio.

## Recovery

| Outcome | Next action |
| --- | --- |
| User decline/cancel/unavailable form | No file bytes were read or uploaded. Start again only when the user intends to confirm. A rejected second prompt may leave an unused create ticket. |
| File changed after consent or during transfer | MuxSense stops without confirming the changed file. Keep the source stable, inspect gateway state if a PUT started, then obtain fresh approval before a new upload. Already sent bytes cannot be recalled. |
| `processing` | Keep `video_id`. Call metadata with only that ID. No reupload. |
| Complete timeout/network error, HTTP 408/429/5xx | Error includes a safe resumable `video_id` after successful PUT. Retry only completion with that ID. |
| Complete HTTP `video_expired` | The tool returns `expired` and stops polling. Other nontransient HTTP/protocol failures require checking gateway configuration/state and are not automatically retried. |
| PUT failed/lost response | Upload outcome can be uncertain. No automatic retry. Inspect the gateway before authorizing a new upload. |
| `failed` or `expired` | Official terminal state is returned with `isError:true`. Check the gateway. Only start another upload after fresh human confirmation. |
| Read fails or returns too many frames | No file upload occurs. Check readiness/settings and request a smaller segment if appropriate. |

The server keeps tool state in memory. No local consent survives a call, and no job index is persisted. Keep returned IDs in the host if continued polling is needed. Interrupting/cancelling a call aborts its HTTP/file loop and elicitation. Remote uploads or already-triggered processing may continue independently on the gateway.
