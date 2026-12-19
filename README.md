# MuxSense MCP

[简体中文](https://github.com/Gululu8023/muxsense-mcp/blob/main/README.zh-CN.md) · [Configuration](https://github.com/Gululu8023/muxsense-mcp/blob/main/docs/configuration.md) · [Tools and API](https://github.com/Gululu8023/muxsense-mcp/blob/main/docs/tools.md) · [GitHub](https://github.com/Gululu8023/muxsense-mcp) · [LINUX DO](https://linux.do)

MuxSense is a standalone MCP server that gives a multimodal AI client access to local recordings, video frames, and soundtracks. Ask your model to summarize a meeting recording or compare what a presenter says with the actions shown in a video.

**Audio works without gateway credentials.** For video, connect to [MuxRelay](https://github.com/Gululu8023/muxrelay) or another gateway that implements the [MuxRelay video API](https://github.com/Gululu8023/muxrelay/blob/main/docs/api.md#video-media-api). Your client sends the media to the selected model for analysis. MuxSense runs locally without FFmpeg or a local inference engine.

| Tool | Purpose | Gateway credentials |
| --- | --- | --- |
| `audio_read` | Return the original audio file as inline MCP audio | None |
| `video_get_metadata` | Upload a video, check processing status, and retrieve available metadata | Required |
| `video_view` | Read one frame page and/or audio for a time range, with explicit continuation arguments | Required |

## Quick start

Use **Node.js 22.16 or later** and an MCP client that supports stdio and **form elicitation**. Both the client and the selected model must accept the audio or image content you want to use.

Add a local MCP server named `muxsense` to your client. For npm, use the following launch command.

```sh
npx -y muxsense-mcp@latest
```

With pnpm, use `pnpm dlx muxsense-mcp@latest`. Your client launches the server and communicates over stdio. `latest` is an npm release tag and may differ from the most recently published version. After the publisher updates the tag, restart the MCP process to use the tagged version. If your existing configuration pins a version, change it to `muxsense-mcp@latest` once. You can also [run from source](#run-from-source).

For audio alone, the command and arguments are sufficient. Restart the client, check that `audio_read` appears in the tool list, and supply an absolute path accessible on the machine running MuxSense.

> Use audio_read to read /home/alex/Media/meeting.wav and list the decisions and action items.

Check the file path, size, and how the media will be used before approving. The client may send the original audio to its model provider.

## Connect to MuxRelay

In the MuxRelay admin console, open **Use key**. On the key usage page, open **Client configuration**. Select **Codex** and turn on **Enable audio and video understanding** to copy the combined TOML configuration. If Codex is already configured, merge only the `mcp_servers.muxsense` section and keep other servers. For other MCP clients, use the manual JSON example below.

**Protect your Client Key.** The copied MCP configuration contains the full key, even if you later switch the model provider to Codex sign-in. Keep that file private. To supply the key through an environment variable, use the manual TOML example below.

Video requires the gateway API base URL and a Client Key. The explicitly configured gateway supports HTTP and HTTPS on public or private networks, including domain names and local addresses. The MuxRelay operator must provide an OpenAI OAuth account with video access. Upstream account credentials stay on the gateway.

`GATEWAY_MODEL` defaults to `gpt-6.3-astra`. The gateway uses it to route video creation requests and check access. Changing it does not change the current chat model; the client sends media to its selected model for understanding.

### Codex (TOML)

Merge the following into `~/.codex/config.toml`. Replace the example URL, keeping the gateway's API path prefix. Set `GATEWAY_API_KEY` in the environment that starts Codex and restart the client. For audio alone, omit `env_vars` and the entire `[mcp_servers.muxsense.env]` table.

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

### Other MCP clients (JSON)

Use this example for clients that support `mcpServers`. Replace the example URL and key. If your client has a secret manager, use it to supply `GATEWAY_API_KEY`. For audio alone, remove the `env` object.

```json
{
  "mcpServers": {
    "muxsense": {
      "command": "npx",
      "args": ["-y", "muxsense-mcp@latest"],
      "env": {
        "GATEWAY_BASE_URL": "https://gateway.example/v1",
        "GATEWAY_API_KEY": "YOUR_MUXRELAY_CLIENT_KEY",
        "GATEWAY_MODEL": "gpt-6.3-astra"
      }
    }
  }
}
```

On **Windows**, Codex uses `"npx"` directly as shown above. Other MCP clients that need a command shell can use `command = "cmd"` and `args = ["/d", "/c", "npx", "-y", "muxsense-mcp@latest"]` instead. Leave the other settings unchanged.

## Analyze a video

Once all three tools appear, try a request like this.

> Inspect /home/alex/Media/demo.mp4 and use the frames and narration from the first 20 seconds to list the steps in order.

1. `video_get_metadata` asks once for permission to send the filename, size, and media type to the configured gateway and stream the original video directly to its designated signed storage. The prompt shows the full local path, format and size, without connection addresses. Declining makes no network request. The upload carries no gateway credentials or cookies, and later requested media is returned to the current client and model.
2. If the result is `processing`, call the same tool with only the returned `video_id` to check progress without uploading again. MuxRelay IDs expire one hour after creation and require the original Client Key.
3. Once the video is `ready`, use `video_view` to read a segment. The default includes both frames and audio. Request at most 60 seconds and 60 frames per window. Each call returns one media page, which may contain only audio. For complete analysis, follow the first JSON block’s `next_call` until `has_more` is false; you may stop early. Official cursor continuation keeps every original argument unchanged, including modalities, and uses only the returned `vc_` token once. Older gateways retain time continuation. Keep the same `video_id` and use `audio_next_call` for any outstanding original-window soundtrack. Audio arrives in labeled time chunks and may continue after frames finish. Check `audio_coverage` and `audio_missing_ranges`; complete only after all requested ranges arrive. Covered duplicates are omitted, new chunks stay unchanged. Partial or pending audio does not mean silence. Split longer videos into consecutive windows.

## Privacy and limits

- Every new local read or upload requires fresh approval. MuxSense stops if you decline, cancel, time out, or cannot interact with a form. Keep the file unchanged during transfer.
- MuxSense reads explicit process environment settings. It never reads Codex login files, browser cookies, or other client credentials.
- Default limits are 20 MiB per audio file, 512 MiB per video, 32 MiB per gateway response, and 7 MiB per complete MCP JSON-RPC tool response (`MAX_MCP_OUTPUT_BYTES`, configurable from 1 KiB to 32 MiB). MuxSense checks the exact Base64 output size before audio approval or content reads and returns accepted audio whole in its original format. Video output that is too large requires a shorter window, lower fps/resolution, or separate audio using the same ID. Client message limits and model input limits may be lower.
- Storage uses HTTPS and accepts public DNS addresses plus the common `198.18.0.0/15` Fake-IP range for domain names by default. Set [`ALLOW_STORAGE_FAKE_IP=false`](docs/configuration.md#fake-ip-dns-compatibility) to require public DNS addresses. TLS verification and DNS pinning remain enforced.
- Video availability depends on the gateway and upstream account permissions. Use an absolute local path. Dragged attachments may not expose a readable path to the server.

See the [configuration reference](https://github.com/Gululu8023/muxsense-mcp/blob/main/docs/configuration.md) and [recovery guide](https://github.com/Gululu8023/muxsense-mcp/blob/main/docs/tools.md#recovery). When [reporting an issue](https://github.com/Gululu8023/muxsense-mcp/issues), include the client, model, and versions. Remove credentials, signed URLs, local paths, and private media.

## Run from source

```sh
git clone https://github.com/Gululu8023/muxsense-mcp.git
cd muxsense-mcp
npm ci
npm run build
```

Set `command` to `"node"` and `args` to an array containing only the absolute path to the compiled entry point, such as `["/home/alex/muxsense-mcp/dist/cli.js"]`. Keep the same environment settings.

For local development, [source reload](docs/configuration.md#development-source-reload) applies source edits on the next tool call while keeping the MCP connection. The packaged CLI continues to use the compiled server.

MuxSense uses TypeScript and the official MCP SDK. `npm test` exercises the tools over stdio with local mock gateways. `npm pack` builds a tarball with the compiled server, documentation, and license. The automated tests use no live upstream accounts.

[Apache-2.0 license](https://github.com/Gululu8023/muxsense-mcp/blob/main/LICENSE)
