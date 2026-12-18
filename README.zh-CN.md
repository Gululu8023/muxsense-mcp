# MuxSense MCP

[English](README.md) · [配置参考](docs/configuration.zh-CN.md) · [工具与接口](docs/tools.zh-CN.md) · [问题反馈](https://github.com/Gululu8023/muxsense-mcp/issues)

MuxSense 是独立的本地 MCP 服务，让支持多模态输入的 AI 客户端读取录音、查看视频画面并收听音轨。你可以让当前模型整理会议录音，或对照演示视频中的操作与讲解，分析指定片段。

**只读取音频时，无需为 MuxSense 配置网关。** 视频功能通过 [MuxRelay](https://github.com/Gululu8023/muxrelay) 或实现相同[视频接口规范](https://github.com/Gululu8023/muxrelay/blob/main/docs/api.md#video-media-api)的网关提供。媒体内容由客户端交给所选模型理解，本机无需安装 FFmpeg 或部署推理模型。

| 工具 | 用途 | 网关凭据 |
| --- | --- | --- |
| `audio_read` | 读取本地音频，以 MCP 音频内容返回原始文件 | 无需 |
| `video_get_metadata` | 上传视频，查询处理状态，获取时长、分辨率等可用信息 | 需要 |
| `video_view` | 按时间段读取画面、音轨或两者，可指定帧率和分辨率 | 需要 |

## 快速开始

需要 **Node.js 22.16 或更高版本**，以及支持 stdio 和 MCP 交互式表单确认的客户端。客户端与所选模型还须支持相应的音频或图像输入。

在客户端中添加名为 `muxsense` 的本地 MCP 服务。使用 npm 时，请将以下命令填入客户端的启动设置。

```sh
npx -y muxsense-mcp@0.1.0-beta.2
```

使用 pnpm 时，可将启动命令换为 `pnpm dlx muxsense-mcp@0.1.0-beta.2`。两种方式均由客户端启动进程，通过标准输入输出交换消息，无需单独启动后台服务。请先在[项目发行页](https://github.com/Gululu8023/muxsense-mcp/releases)核对版本。若软件源中找不到该版本，可[从源码运行](#从源码运行)。

仅使用音频时，配置启动命令和参数即可。重启客户端后，确认工具列表中有 `audio_read`，再提供 MuxSense 所在设备可访问的本地绝对路径。以下示例使用 Windows 路径。

> 请用 audio_read 读取 D:/Media/meeting.wav，整理会议决定和待办事项。

确认文件路径、大小和接收方后，MuxSense 才会读取音频。客户端可能将原始音频发送给模型服务商。

## 接入 MuxRelay

在 MuxRelay 管理端或密钥用量页打开「使用密钥」，选择「MuxSense MCP」复制 TOML 或 JSON 配置。首次配置 Codex 时，也可以勾选「同时配置 MuxSense」。已有配置时，仅合并 `muxsense` 对应的部分，保留其他服务。

**请妥善保管密钥。** MuxRelay 默认生成的 MuxSense 配置包含完整的 Client Key，即使 Codex 已开启「登录时输入密钥」。请勿分享或提交含密钥的文件。可在复制前切换为环境变量模式。

视频功能需要网关地址和 Client Key。显式配置的网关无论公网、内网、域名还是本机均支持 HTTP 和 HTTPS。使用 MuxRelay 时，网关还须有具备视频访问权限的 OpenAI OAuth 账号。上游账号由网关管理，客户端只需提供网关密钥。

### Codex 配置（TOML）

将以下内容合并到 `~/.codex/config.toml`，替换网关地址并保留 API 路径前缀。在启动 Codex 的环境中设置 `GATEWAY_API_KEY`，然后重启客户端。仅使用音频时，省略 `env_vars` 和整个 `[mcp_servers.muxsense.env]` 配置段。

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

### 其他 MCP 客户端（JSON）

以下示例适用于使用 `mcpServers` 的客户端。请替换网关地址和密钥占位符。若客户端提供密钥管理功能，建议通过该功能注入 `GATEWAY_API_KEY`。仅使用音频时，移除整个 `env` 对象。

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

**Windows** 下如需通过命令解释器启动 npm，请将上述示例中的 `command` 改为 `"cmd"`，将 `args` 改为 `["/d", "/c", "npx", "-y", "muxsense-mcp@0.1.0-beta.2"]`。其他配置保持不变。

## 分析视频

配置生效后，工具列表中应包含全部三个工具。可以向客户端提出以下请求。

> 请读取 D:/Media/demo.mp4 的视频信息，结合前 20 秒的画面和讲解，按时间顺序列出操作步骤。

1. `video_get_metadata` 先请求授权，将文件名、大小和媒体类型发送至网关。第二次确认上传目标后，MuxSense 使用签名地址将原始视频直接上传至存储服务。网关密钥和 Cookie 不会随文件发送。
2. 若状态为 `processing`，使用返回的 `video_id` 继续查询，无需重新上传。MuxRelay 的视频 ID 自创建起一小时内有效，后续请求须使用原 Client Key。
3. 状态变为 `ready` 后，调用 `video_view` 读取所需片段。默认同时读取画面与音轨。单次最长 60 秒，最多 60 帧，长视频请分段读取。

## 隐私与限制

- 每次读取或上传本地文件都需要重新授权。拒绝、取消、确认超时或客户端无法展示表单时，MuxSense 会停止操作。请在传输期间保持文件不变。
- MuxSense 只使用显式传入的环境变量，不读取 Codex 登录文件、浏览器 Cookie 或其他客户端凭据。
- 默认限制为音频 20 MiB、视频 512 MiB、单次网关响应 32 MiB。音频以原始格式完整返回。客户端消息大小和模型输入限制可能更低。
- Beta 阶段，实际视频处理能力取决于网关和上游账号权限。请使用本地绝对路径，附件拖放能否提供可访问的路径取决于客户端。

详见[配置参考](docs/configuration.zh-CN.md)和[工具调用与故障处理](docs/tools.zh-CN.md)。[提交问题](https://github.com/Gululu8023/muxsense-mcp/issues)时请附上客户端、模型及版本信息，并移除密钥、签名链接、本地路径和私人媒体内容。

## 从源码运行

```sh
git clone https://github.com/Gululu8023/muxsense-mcp.git
cd muxsense-mcp
npm ci
npm run build
```

在客户端配置中将 `command` 改为 `"node"`，将 `args` 改为仅包含编译入口绝对路径的数组，例如 `["D:/Projects/muxsense-mcp/dist/cli.js"]`。其余环境变量保持不变。

项目基于 TypeScript 和官方 MCP SDK 开发。`npm test` 使用本地模拟网关验证工具行为，`npm pack` 生成包含编译产物、文档和许可证的安装包。自动化测试不调用真实上游账号。

[Apache-2.0 许可证](LICENSE)
