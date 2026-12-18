# MuxSense MCP

[简体中文](https://github.com/Gululu8023/muxsense-mcp/blob/main/README.zh-CN.md) · [Configuration](https://github.com/Gululu8023/muxsense-mcp/blob/main/docs/configuration.md) · [Tools and API](https://github.com/Gululu8023/muxsense-mcp/blob/main/docs/tools.md) · [GitHub](https://github.com/Gululu8023/muxsense-mcp)

MuxSense is a standalone MCP server that gives a multimodal AI client access to local recordings, video frames, and soundtracks. Ask your model to summarize a meeting recording or compare what a presenter says with the actions shown in a video.

**Audio works without gateway credentials.** For video, connect to [MuxRelay](https://github.com/Gululu8023/muxrelay) or another gateway that implements the [MuxRelay video API](https://github.com/Gululu8023/muxrelay/blob/main/docs/api.md#video-media-api). Your client sends the media to the selected model for analysis. MuxSense runs locally without FFmpeg or a local inference engine.

| Tool | Purpose | Gateway credentials |
| --- | --- | --- |
| `audio_read` | Return the original audio file as inline MCP audio | None |
| `video_get_metadata` | Upload a video, check processing status, and retrieve available metadata | Required |
| `video_view` | Read frames, audio, or both for a time range, with optional frame rate and resolution | Required |

## Quick start

Use **Node.js 22.16 or later** and an MCP client that supports stdio and **form elicitation**. Both the client and the selected model must accept the audio or image content you want to use.

Add a local MCP server named `muxsense` to your client. For npm, use the following launch command.

```sh
npx -y muxsense-mcp@0.1.0-beta.2
```

With pnpm, use `pnpm dlx muxsense-mcp@0.1.0-beta.2`. Your client launches the server and communicates over stdio. Check the version against the [project releases](https://github.com/Gululu8023/muxsense-mcp/releases) before running it. If your registry lacks that version, [run from source](#run-from-source).

For audio alone, the command and arguments are sufficient. Restart the client, check that `audio_read` appears in the tool list, and supply an absolute path accessible on the machine running MuxSense.

> Use audio_read to read /home/alex/Media/meeting.wav and list the decisions and action items.

Check the file path, size, and destination before approving. The client may send the original audio to its model provider.

## Connect to MuxRelay

In the MuxRelay admin console or key usage page, open **Use key** and select **MuxSense MCP** to copy TOML or JSON. When setting up Codex, you can include MuxSense in the same configuration. If you already have other servers, merge only the `muxsense` entry.

**Protect your Client Key.** MuxRelay includes the full key in the generated MCP configuration by default, even when Codex prompts for a key at login. Keep that file private or select environment variable mode before copying.

Video requires the gateway API base URL and a Client Key. The explicitly configured gateway supports HTTP and HTTPS on public or private networks, including domain names and local addresses. The MuxRelay operator must provide an OpenAI OAuth account with video access. Upstream account credentials stay on the gateway.

### Codex (TOML)

Merge the following into `~/.codex/config.toml`. Replace the example URL, keeping the gateway's API path prefix. Set `GATEWAY_API_KEY` in the environment that starts Codex and restart the client. For audio alone, omit `env_vars` and the entire `[mcp_servers.muxsense.env]` table.

```toml
[mcp_servers.muxsense]
command = "npx"
args = ["-y", "muxsense-mcp@0.1.0-beta.2"]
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
      "args": ["-y", "muxsense-mcp@0.1.0-beta.2"],
      "env": {
        "GATEWAY_BASE_URL": "https://gateway.example/v1",
        "GATEWAY_API_KEY": "YOUR_MUXRELAY_CLIENT_KEY",
        "GATEWAY_MODEL": "gpt-6.3-astra"
      }
    }
  }
}
```

On **Windows**, if the client needs a command shell to launch npm, set `command` to `"cmd"` and `args` to `["/d", "/c", "npx", "-y", "muxsense-mcp@0.1.0-beta.2"]` in either example. Leave the other settings unchanged.

## Analyze a video

Once all three tools appear, try a request like this.

> Inspect /home/alex/Media/demo.mp4 and use the frames and narration from the first 20 seconds to list the steps in order.

1. `video_get_metadata` asks for permission to send the filename, size, and media type to the gateway. After you confirm the storage destination in a second prompt, MuxSense streams the original video directly to the signed upload URL. The upload carries no gateway credentials or cookies.
2. If the result is `processing`, call the same tool with only the returned `video_id` to check progress without uploading again. MuxRelay IDs expire one hour after creation and require the original Client Key.
3. Once the video is `ready`, use `video_view` to read a segment. The default includes both frames and audio. Request at most 60 seconds and 60 frames per call. Split longer videos into consecutive segments.

## Privacy and limits

- Every new local read or upload requires fresh approval. MuxSense stops if you decline, cancel, time out, or cannot interact with a form. Keep the file unchanged during transfer.
- MuxSense reads explicit process environment settings. It never reads Codex login files, browser cookies, or other client credentials.
- Default limits are 20 MiB per audio file, 512 MiB per video, and 32 MiB per gateway response. MuxSense returns audio whole in its original format. Client message limits and model input limits may be lower.
- During the beta, video availability depends on the gateway and upstream account permissions. Use an absolute local path. Dragged attachments may not expose a readable path to the server.

See the [configuration reference](https://github.com/Gululu8023/muxsense-mcp/blob/main/docs/configuration.md) and [recovery guide](https://github.com/Gululu8023/muxsense-mcp/blob/main/docs/tools.md#recovery). When [reporting an issue](https://github.com/Gululu8023/muxsense-mcp/issues), include the client, model, and versions. Remove credentials, signed URLs, local paths, and private media.

## Run from source

```sh
git clone https://github.com/Gululu8023/muxsense-mcp.git
cd muxsense-mcp
npm ci
npm run build
```

Set `command` to `"node"` and `args` to an array containing only the absolute path to the compiled entry point, such as `["/home/alex/muxsense-mcp/dist/cli.js"]`. Keep the same environment settings.

MuxSense uses TypeScript and the official MCP SDK. `npm test` exercises the tools over stdio with local mock gateways. `npm pack` builds a tarball with the compiled server, documentation, and license. The automated tests use no live upstream accounts.

[Apache-2.0 license](https://github.com/Gululu8023/muxsense-mcp/blob/main/LICENSE)
