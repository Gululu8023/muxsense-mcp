# MuxSense MCP

[English](README.md) · [配置参考](docs/configuration.zh-CN.md) · [工具与接口](docs/tools.zh-CN.md) · [问题反馈](https://github.com/Gululu8023/muxsense-mcp/issues) · [LINUX DO](https://linux.do)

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
npx -y muxsense-mcp@latest
```

使用 pnpm 时，可将启动命令换为 `pnpm dlx muxsense-mcp@latest`。两种方式均由客户端启动进程，通过标准输入输出交换消息，无需单独启动后台服务。`latest` 是 npm 发布标签，可能与最近发布的版本不同。发布者更新标签后，需重启 MCP 进程以使用标签对应的版本。旧配置若固定了版本号，需先手动改为 `muxsense-mcp@latest`。也可[从源码运行](#从源码运行)。

仅使用音频时，配置启动命令和参数即可。重启客户端后，确认工具列表中有 `audio_read`，再提供 MuxSense 所在设备可访问的本地绝对路径。以下示例使用 Windows 路径。

> 请用 audio_read 读取 D:/Media/meeting.wav，整理会议决定和待办事项。

确认文件路径、大小和接收方后，MuxSense 才会读取音频。客户端可能将原始音频发送给模型服务商。

## 接入 MuxRelay

在 MuxRelay 管理端打开「使用密钥」，或在密钥用量页打开「客户端配置」。选择 Codex，打开「开启音视频理解支持」后复制组合 TOML 配置。已有 Codex 配置时，仅合并 `mcp_servers.muxsense` 部分，保留其他服务。其他 MCP 客户端请手动使用下方 JSON 示例。

**请妥善保管密钥。** 复制的 MCP 配置包含完整的 Client Key，之后将模型服务改用 Codex 登录模式也不会移除 MCP 密钥。请勿分享或提交含密钥的文件。如需通过环境变量传入密钥，请手动使用下方 TOML 示例。

视频功能需要网关地址和 Client Key。显式配置的网关无论公网、内网、域名还是本机均支持 HTTP 和 HTTPS。使用 MuxRelay 时，网关还须有具备视频访问权限的 OpenAI OAuth 账号。上游账号由网关管理，客户端只需提供网关密钥。

`GATEWAY_MODEL` 默认是 `gpt-6.3-astra`，在创建视频时供网关选路和校验权限。修改该值不会切换客户端的对话模型，音视频内容仍由客户端交给当前所选模型理解。

### Codex 配置（TOML）

将以下内容合并到 `~/.codex/config.toml`，替换网关地址并保留 API 路径前缀。在启动 Codex 的环境中设置 `GATEWAY_API_KEY`，然后重启客户端。仅使用音频时，省略 `env_vars` 和整个 `[mcp_servers.muxsense.env]` 配置段。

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

### 其他 MCP 客户端（JSON）

以下示例适用于使用 `mcpServers` 的客户端。请替换网关地址和密钥占位符。若客户端提供密钥管理功能，建议通过该功能注入 `GATEWAY_API_KEY`。仅使用音频时，移除整个 `env` 对象。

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

**Windows** 下 Codex 也可直接使用上述 `"npx"` 配置。仅其他 MCP 客户端需要命令解释器时，才将 `command` 改为 `"cmd"`，将 `args` 改为 `["/d", "/c", "npx", "-y", "muxsense-mcp@latest"]`。其他配置保持不变。

## 分析视频

配置生效后，工具列表中应包含全部三个工具。可以向客户端提出以下请求。

> 请读取 D:/Media/demo.mp4 的视频信息，结合前 20 秒的画面和讲解，按时间顺序列出操作步骤。

1. `video_get_metadata` 仅请求一次授权，允许将文件名、大小和媒体类型发送至已配置网关，并将原始视频直传指定签名存储。表单保留完整本地路径、格式和大小，不显示连接地址，拒绝时不会发送网络请求。网关密钥和 Cookie 不会随文件发送，后续媒体交给当前客户端和模型。
2. 若状态为 `processing`，使用返回的 `video_id` 继续查询，无需重新上传。MuxRelay 的视频 ID 自创建起一小时内有效，后续请求须使用原 Client Key。
3. 状态变为 `ready` 后，调用 `video_view` 读取所需片段。默认同时读取画面与音轨。每个时间窗最长 60 秒，最多 60 帧，每次只返回一页媒体，也可能只有音频。完整分析时，按首条 JSON 中的 `next_call` 继续，直到 `has_more=false`；也可提前停止。官方游标续页须保持全部原参数（含 modalities）不变，仅使用返回的 `vc_` 令牌一次；旧网关保留时间续读。始终使用同一 `video_id`，保留 `audio_next_call` 中尚未完成的原窗音轨待办，音轨按时间标签分块交付，画面已齐后仍可能继续；检查 `audio_coverage` 与 `audio_missing_ranges`，完整覆盖后才算取音完成。已覆盖的重复块被过滤，新块原样保留。部分或 `pending` 音轨不代表静音。长视频请分窗读取。

## 隐私与限制

- 每次读取或上传本地文件都需要重新授权。拒绝、取消、确认超时或客户端无法展示表单时，MuxSense 会停止操作。请在传输期间保持文件不变。
- MuxSense 只使用显式传入的环境变量，不读取 Codex 登录文件、浏览器 Cookie 或其他客户端凭据。
- 默认限制为音频 20 MiB、视频 512 MiB、单次网关响应 32 MiB，以及完整 MCP JSON-RPC 工具响应 7 MiB（`MAX_MCP_OUTPUT_BYTES`，可设为 1 KiB 至 32 MiB）。独立音频在确认和读取内容前核算 Base64 输出大小，符合限制时以原始格式完整返回。视频输出过大时，使用同一 ID 缩短窗口、降低帧率或分辨率，或单独读取音轨。客户端消息大小和模型输入限制可能更低。
- 存储使用 HTTPS，默认接受公网 DNS 及域名解析中的常用 `198.18.0.0/15` Fake-IP 网段。设 [`ALLOW_STORAGE_FAKE_IP=false`](docs/configuration.zh-CN.md#fake-ip-dns-兼容) 可恢复仅接受公网 DNS，证书校验和 DNS 固定仍保留。
- 视频处理能力取决于网关和上游账号权限。请使用本地绝对路径，附件拖放能否提供可访问的路径取决于客户端。

详见[配置参考](docs/configuration.zh-CN.md)和[工具调用与故障处理](docs/tools.zh-CN.md)。[提交问题](https://github.com/Gululu8023/muxsense-mcp/issues)时请附上客户端、模型及版本信息，并移除密钥、签名链接、本地路径和私人媒体内容。

## 从源码运行

```sh
git clone https://github.com/Gululu8023/muxsense-mcp.git
cd muxsense-mcp
npm ci
npm run build
```

在客户端配置中将 `command` 改为 `"node"`，将 `args` 改为仅包含编译入口绝对路径的数组，例如 `["D:/Projects/muxsense-mcp/dist/cli.js"]`。其余环境变量保持不变。

本地开发可使用[源码热重载](docs/configuration.zh-CN.md#开发源码热重载)，后续工具调用会加载源码修改，MCP 连接保持不变。正式安装包仍使用编译后的服务。

项目基于 TypeScript 和官方 MCP SDK 开发。`npm test` 使用本地模拟网关验证工具行为，`npm pack` 生成包含编译产物、文档和许可证的安装包。自动化测试不调用真实上游账号。

[Apache-2.0 许可证](LICENSE)
