# MuxSense configuration

[简体中文](configuration.zh-CN.md) · [Quick start](../README.md) · [Tools and API](tools.md) · [MuxRelay setup](https://github.com/Gululu8023/muxrelay/blob/main/deploy/README.md#muxsense-mcp)

## Audio without a gateway

For clients that accept `mcpServers`, the following configuration exposes `audio_read`. The client must support interactive MCP forms and audio content. Your client still handles authentication with its model provider.

```json
{
  "mcpServers": {
    "muxsense": {
      "command": "npx",
      "args": ["-y", "muxsense-mcp@0.1.0-beta.2"]
    }
  }
}
```

## Video with MuxRelay

Supply the gateway's **API base URL** and a **Client Key**. The [README](../README.md#connect-to-muxrelay) covers Codex and other MCP clients. For Codex on Windows, use the following TOML if the client needs the command shell to launch npm.

```toml
[mcp_servers.muxsense]
command = "cmd"
args = ["/d", "/c", "npx", "-y", "muxsense-mcp@0.1.0-beta.2"]
startup_timeout_sec = 30
tool_timeout_sec = 300
env_vars = ["GATEWAY_API_KEY"]

[mcp_servers.muxsense.env]
GATEWAY_BASE_URL = "https://gateway.example/v1"
GATEWAY_MODEL = "gpt-6.3-astra"
```

Replace the URL with your own gateway and set `GATEWAY_API_KEY` in the environment that launches Codex. The `env_vars` entry forwards that variable to MuxSense. Codex login settings do not supply an MCP key. If your JSON client cannot expand `${GATEWAY_API_KEY}`, use its secret manager or a private configuration file. Never commit a real key.

Restart the client after changing the environment. If only `audio_read` appears, verify that the process receives **both** settings. If all three tools appear but video requests fail, check the gateway's [API support](https://github.com/Gululu8023/muxrelay/blob/main/docs/api.md#video-media-api), upstream account permissions and the model selected for video creation. `GATEWAY_MODEL` does not switch your chat model.

## Environment variables

MuxSense uses the process environment. It does not load `.env` files or discover client credentials. Invalid values stop startup with a generic error on stderr. MuxSense takes no command-line flags.

| Variable | Default | Contract |
| --- | --- | --- |
| `GATEWAY_BASE_URL` | Unset | Enables video only together with the key. HTTP or HTTPS for public, private, domain-name or local gateways. No URL credentials/query/fragment. Existing path prefix is preserved. |
| `GATEWAY_API_KEY` | Unset | Explicit gateway Bearer secret. Use printable ASCII without whitespace, 1–8192 characters. Never sent to storage. |
| `GATEWAY_MODEL` | `gpt-6.3-astra` | Model sent on video creation. 1–200 ASCII letters/digits or `._:/-`. |
| `VIDEO_CREATE_PATH` | `media/videos` | Relative POST create path, no leading slash. |
| `VIDEO_COMPLETE_PATH` | `media/videos/{video_id}/complete` | Relative POST completion/status path, exactly one `{video_id}`. |
| `VIDEO_READ_PATH` | `media/videos/{video_id}/read` | Relative POST segment path, exactly one `{video_id}`. |
| `MAX_AUDIO_BYTES` | `20971520` | 1–104857600 bytes. Whole original audio is returned inline. |
| `MAX_VIDEO_BYTES` | `536870912` | 1–8589934592 bytes. Original video is streamed in 64 KiB chunks. |
| `MAX_RESPONSE_BYTES` | `33554432` | 1024–33554432 bytes for each remote response, including PUT response. |
| `MAX_CLIP_SECONDS` | `60` | Integer 1–60, video_view segment bound only. Audio may have host/model limits. |
| `REQUEST_TIMEOUT_MS` | `60000` | 100–600000 ms, whole DNS + HTTP request + transfer deadline. |
| `PROCESSING_TIMEOUT_MS` | `120000` | 0–3600000 ms polling window. A value of 0 makes one completion request. An in-flight HTTP request retains its own deadline. |
| `POLL_INTERVAL_MS` | `1000` | 10–60000 ms between processing status requests. |
| `CONSENT_TIMEOUT_MS` | `300000` | 100–1800000 ms per human confirmation. |

Paths consist of slash-separated ASCII letters, digits, `_`, and `-` (plus the specified placeholder). Absolute paths, dots/traversal, query strings, percent escapes, and alternate origins are rejected. For example, base `https://gateway.example/v1` and `VIDEO_CREATE_PATH=media/videos` resolve to `https://gateway.example/v1/media/videos`.

## Timeouts and storage

Keep the host's tool-call timeout longer than the expected human confirmation and upload/polling time. Call cancellation aborts outstanding work. Use a shorter processing window to obtain a `processing` result quickly, then resume with `video_id`. Inline audio/images are subject to the host's MCP message-size and multimodal input limits.

Storage enforces HTTPS, safe public DNS/IP destinations, certificate verification, no redirects, and an upload-header allowlist. Allowed headers include `content-type` (must match the file), `content-md5`, `digest`, `x-amz-*`, `x-goog-*`, and `x-ms-*`. Azure `*.blob.core.windows.net` uploads receive `x-ms-blob-type: BlockBlob` when the gateway did not supply it. Bearer auth, Cookie, Host, forwarding, and connection headers are refused. There is no production environment override for insecure signed storage. Only the automated test fixture injects HTTP-loopback storage support programmatically.

The explicitly configured gateway supports HTTP and HTTPS on public or private networks, including domain names and local addresses. Dynamically returned storage destinations must use HTTPS and resolve to public addresses. Certificate verification is explicitly enabled even if the host environment disables Node's default TLS verification.

If a response exceeds the client's limit, request a shorter video segment or reduce its frame rate. Base64 adds about one third to the media size. Uploads stream from an open file, while standalone audio must fit in a single MCP response.
