# MuxSense configuration

[简体中文](configuration.zh-CN.md) · [Quick start](../README.md) · [Tools and API](tools.md) · [MuxRelay setup](https://github.com/Gululu8023/muxrelay/blob/main/deploy/README.md#muxsense-mcp)

`muxsense-mcp@latest` follows the npm `latest` release tag, which may differ from the most recently published version. After the publisher updates it, restart the MCP process to use the tagged version. Existing configurations pinned to a version need a one-time manual change to `muxsense-mcp@latest`.

## Audio without a gateway

For clients that accept `mcpServers`, the following configuration exposes `audio_read`. The client must support interactive MCP forms and audio content. Your client still handles authentication with its model provider.

```json
{
  "mcpServers": {
    "muxsense": {
      "command": "npx",
      "args": ["-y", "muxsense-mcp@latest"]
    }
  }
}
```

## Video with MuxRelay

Supply the gateway's **API base URL** and a **Client Key**. The [README](../README.md#connect-to-muxrelay) covers Codex and other MCP clients. Codex uses the following TOML with npx directly on Windows and other platforms.

```toml
[mcp_servers.muxsense]
command = "npx"
args = ["-y", "muxsense-mcp@latest"]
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
| `ALLOW_STORAGE_FAKE_IP` | `true` | Strict `true`/`false`. Accepts DNS answers in `198.18.0.0/15` (198.18/198.19) for HTTPS storage domains by default. Set `false` to require public addresses. Fake-IP literals, localhost names and any other nonpublic DNS answer remain refused. |
| `GATEWAY_MODEL` | `gpt-6.3-astra` | Model used for gateway routing and permission checks when creating a video. Does not change the chat model. 1–200 ASCII letters/digits or `._:/-`. |
| `VIDEO_CREATE_PATH` | `media/videos` | Relative POST create path, no leading slash. |
| `VIDEO_COMPLETE_PATH` | `media/videos/{video_id}/complete` | Relative POST completion/status path, exactly one `{video_id}`. |
| `VIDEO_READ_PATH` | `media/videos/{video_id}/read` | Relative POST segment path, exactly one `{video_id}`. |
| `MAX_AUDIO_BYTES` | `20971520` | 1–104857600 bytes. Whole original audio is returned inline. |
| `MAX_VIDEO_BYTES` | `536870912` | 1–8589934592 bytes. Original video is streamed in 64 KiB chunks. |
| `MAX_RESPONSE_BYTES` | `33554432` | 1024–33554432 bytes for each remote response, including PUT response; video_view shares this network budget across its one frame page and any bounded original-window audio supplement. |
| `MAX_MCP_OUTPUT_BYTES` | `7340032` | 1024–33554432 bytes for the final UTF-8 MCP JSON-RPC tool response, including request ID, envelope and trailing newline. Distinct from the network budget. |
| `MAX_CLIP_SECONDS` | `60` | Integer 1–60, video_view segment bound only. Audio may have host/model limits. |
| `REQUEST_TIMEOUT_MS` | `60000` | 100–600000 ms, whole DNS + HTTP request + transfer deadline. |
| `PROCESSING_TIMEOUT_MS` | `120000` | 0–3600000 ms polling window. A value of 0 makes one completion request. An in-flight HTTP request retains its own deadline. |
| `POLL_INTERVAL_MS` | `1000` | 10–60000 ms between processing status requests. |
| `CONSENT_TIMEOUT_MS` | `300000` | 100–1800000 ms per human confirmation. |

Paths consist of slash-separated ASCII letters, digits, `_`, and `-` (plus the specified placeholder). Absolute paths, dots/traversal, query strings, percent escapes, and alternate origins are rejected. For example, base `https://gateway.example/v1` and `VIDEO_CREATE_PATH=media/videos` resolve to `https://gateway.example/v1/media/videos`.

## Timeouts and storage

Keep the host's tool-call timeout longer than the expected human confirmation and upload/polling time. Call cancellation aborts outstanding work. Use a shorter processing window to obtain a `processing` result quickly, then resume with `video_id`. Inline audio/images are subject to the host's MCP message-size and multimodal input limits.

Storage enforces HTTPS, validated network destinations, certificate verification, no redirects, and an upload-header allowlist. Allowed headers include `content-type` (must match the file), `content-md5`, `digest`, `x-amz-*`, `x-goog-*`, and `x-ms-*`. Codex signed uploads receive a missing `x-ms-blob-type: BlockBlob` when the ticket is created and a fresh UUID v4 `x-ms-client-request-id` when the PUT starts, regardless of storage domain. Existing upstream values are preserved. Explicit AWS/GCS signing headers or query parameters (`x-amz-*`, `x-goog-*`, `AWSAccessKeyId` or `GoogleAccessId`) keep their own header contract without these added defaults. `Content-Length` always matches the approved file size. Bearer auth, Cookie, Host, forwarding, and connection headers are refused. There is no production environment override for insecure signed storage. Only the automated test fixture injects HTTP-loopback storage support programmatically.

Storage errors expose only fixed safe error codes. For `MissingRequiredHeader`, a bounded XML response may additionally identify `x-ms-blob-type`, `x-ms-client-request-id`, `Content-Length`, `Content-Type` or `x-ms-version`. Other names, header values and response details remain hidden.

The explicitly configured gateway supports HTTP and HTTPS on public or private networks, including domain names and local addresses. Dynamically returned storage destinations must use HTTPS and resolve to public addresses or the narrow Fake-IP DNS range described below, which is enabled by default. Certificate verification is explicitly enabled even if the host environment disables Node's default TLS verification.

If a response exceeds the output budget, reuse the video ID with a shorter window, lower frame rate/resolution, or separate audio. The final guard covers successful and failed tool results. A pathological request ID that alone prevents even a short error fitting retains its ID and connection and receives the smallest valid tool error. The limit is not a transport override. Base64 adds about one third to the media size. Uploads stream from an open file, while standalone audio must fit in a single MCP response. Its exact Base64 length (`4 * ceil(file_bytes / 3)`) plus MIME/result/envelope overhead is checked before confirmation or content reads. MuxSense never truncates, re-encodes or uses FFmpeg to make audio fit.

### Fake-IP DNS compatibility

HTTPS storage **domain names** accept public DNS answers and the common `198.18.0.0/15` Fake-IP range by default. This supports local Fake-IP DNS/proxies and assumes the local DNS/proxy is trusted. Set `ALLOW_STORAGE_FAKE_IP=false` to disable this exception and require public addresses. On source reload, older running configurations without this field use the new default. Running configurations that already contain `false` stay disabled.

The complete DNS answer must contain only public addresses and/or that Fake-IP range; one private, loopback, link-local or other reserved answer rejects the request. The Fake-IP exception never applies to direct IP URLs, including Fake-IP literals. Localhost names, HTTP storage, URL credentials and redirects remain refused. The chosen validated address stays pinned, TLS still verifies the original storage hostname and certificate, and gateway credentials/cookies are never forwarded. This does not enable a general private-storage network override or affect configured gateway access. Changing this startup environment setting requires a new process.

## Development source reload

Use an existing local checkout with its dependencies installed, and point the MCP client at the absolute path to `scripts/dev.cjs` using the fixed TypeScript runner. Keep the same environment settings.

```sh
npx -y tsx@4.23.16 /absolute/path/muxsense-mcp/scripts/dev.cjs
```

Codex uses `command = "npx"` and `args = ["-y", "tsx@4.23.16", "D:/Projects/muxsense-mcp/scripts/dev.cjs"]` on Windows too. Other MCP clients that require a command shell may use `command = "cmd"` and `args = ["/d", "/c", "npx", "-y", "tsx@4.23.16", "D:/Projects/muxsense-mcp/scripts/dev.cjs"]`. The development entry is excluded from the npm package. The normal CLI never loads development source.

Before each call, the entry checks the contents of JavaScript, TypeScript and JSON files under `src`. Changed modules supply the next callback while existing calls finish with their current implementation. Stdio, the MCP session, initialization and interactive forms remain connected. Reload errors return a fixed safe message without source details and do not replay operations. Fix the source and make the next intended call.

Restart the MCP service after changing tool schemas, tool names or availability, initialization instructions, startup environment/configuration, dependencies or the development entry itself.

Already-running development processes created before the output setting existed use the shared 7 MiB default on source reload. Restart to load a different environment value or after changing the advertised tool schema.
