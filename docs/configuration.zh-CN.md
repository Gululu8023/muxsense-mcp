# MuxSense 配置参考

[English](configuration.md) · [快速开始](../README.zh-CN.md) · [工具与接口](tools.zh-CN.md) · [MuxRelay 接入指南](https://github.com/Gululu8023/muxrelay/blob/main/deploy/README.md#muxsense-mcp)

## 仅使用音频

支持 `mcpServers` 的客户端可直接使用以下配置。MuxSense 会提供 `audio_read`，模型服务的身份验证仍由客户端负责。客户端需要支持 MCP 交互式表单和音频内容。

```json
{
  "mcpServers": {
    "muxsense": {
      "command": "npx",
      "args": ["-y", "muxsense-mcp@0.1.0-beta.1"]
    }
  }
}
```

## 通过 MuxRelay 使用视频

视频工具需要网关的 **API 地址**和 **Client Key**。通用 JSON 和 Codex TOML 示例见[接入 MuxRelay](../README.zh-CN.md#接入-muxrelay)。在 Windows 上，若 Codex 需要通过命令解释器启动 npm，可以使用以下配置。

```toml
[mcp_servers.muxsense]
command = "cmd"
args = ["/d", "/c", "npx", "-y", "muxsense-mcp@0.1.0-beta.1"]
startup_timeout_sec = 30
tool_timeout_sec = 300
env_vars = ["GATEWAY_API_KEY"]

[mcp_servers.muxsense.env]
GATEWAY_BASE_URL = "https://gateway.example/v1"
GATEWAY_MODEL = "gpt-6.3-astra"
```

将示例地址替换为实际网关地址，并在启动 Codex 的环境中设置 `GATEWAY_API_KEY`。`env_vars` 负责将该变量传给 MuxSense。Codex 的登录设置不会自动提供 MCP 密钥。若使用 JSON 配置，请先确认客户端是否支持展开 `${GATEWAY_API_KEY}`。不支持时，请通过客户端的密钥管理功能或个人配置文件提供密钥，切勿将真实密钥提交至仓库。

更改环境变量后请重启客户端。若只显示 `audio_read`，请检查进程是否同时收到地址和密钥。若已显示三个工具但视频调用失败，请核对网关是否支持 [MuxRelay 视频接口](https://github.com/Gululu8023/muxrelay/blob/main/docs/api.md#video-media-api)、上游账号权限以及创建视频时使用的模型。`GATEWAY_MODEL` 不会切换当前对话模型。

## 环境变量

MuxSense 从进程环境读取配置，不自动加载 `.env` 或查找客户端登录凭据。参数无效时，进程停止启动，仅通过标准错误输出通用提示。服务本身不接受命令行配置参数。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GATEWAY_BASE_URL` | 未设置 | 使用 HTTPS。仅 `localhost`、`127.0.0.1`、`[::1]` 可使用 HTTP。保留路径前缀，地址不得包含用户名、密码、查询参数或片段。 |
| `GATEWAY_API_KEY` | 未设置 | 网关 Client Key，长度为 1 至 8192 个不含空白的可打印 ASCII 字符。仅向网关发送。 |
| `GATEWAY_MODEL` | `gpt-6.3-astra` | 创建视频时使用的模型名称，长度为 1 至 200 个字符，允许 ASCII 字母、数字和 `._:/-`。 |
| `VIDEO_CREATE_PATH` | `media/videos` | 创建上传凭据的相对路径。 |
| `VIDEO_COMPLETE_PATH` | `media/videos/{video_id}/complete` | 确认上传和查询状态的相对路径。 |
| `VIDEO_READ_PATH` | `media/videos/{video_id}/read` | 读取视频片段的相对路径。 |
| `MAX_AUDIO_BYTES` | `20971520` | 音频大小上限，允许 1 至 104857600 字节。音频完整返回。 |
| `MAX_VIDEO_BYTES` | `536870912` | 视频大小上限，允许 1 至 8589934592 字节。视频以 64 KiB 为单位流式上传。 |
| `MAX_RESPONSE_BYTES` | `33554432` | 每次远程响应的大小上限，含上传响应，允许 1024 至 33554432 字节。 |
| `MAX_CLIP_SECONDS` | `60` | 单次视频读取时长上限，允许 1 至 60 秒。 |
| `REQUEST_TIMEOUT_MS` | `60000` | 单次请求的总时限，含 DNS 解析、连接和数据传输，允许 100 至 600000 毫秒。 |
| `PROCESSING_TIMEOUT_MS` | `120000` | 处理状态轮询时限，允许 0 至 3600000 毫秒。设为 0 时仅确认一次。已发出的请求仍有独立时限。 |
| `POLL_INTERVAL_MS` | `1000` | 轮询间隔，允许 100 至 60000 毫秒。 |
| `CONSENT_TIMEOUT_MS` | `300000` | 每次用户确认的等待时限，允许 100 至 1800000 毫秒。 |

三个接口路径均从网关地址的现有前缀开始拼接。路径段可使用 ASCII 字母、数字、下划线和连字符，以 `/` 分隔。确认和读取路径都必须恰好包含一个 `{video_id}`。不允许以斜杠开头，也不接受绝对地址、点号、查询参数、百分号编码或 URL 片段。

例如，网关地址为 `https://gateway.example/team/v1` 时，默认创建地址为 `https://gateway.example/team/v1/media/videos`。

## 超时与存储安全

- 客户端的工具调用时限应覆盖人工确认、上传和轮询所需的总时间。可缩短轮询时限，收到 `processing` 后再使用 `video_id` 查询进度。
- Base64 编码会使媒体体积增加约三分之一。若客户端无法接收完整响应，可缩短视频片段或降低帧率。独立音频须能装入单次 MCP 响应。
- 显式配置的 HTTPS 网关可以使用内网地址。网关返回的签名存储地址必须使用 HTTPS 并解析到公网地址。MuxSense 对每次连接固定解析结果，校验证书，拒绝重定向。
- 上传请求头仅允许与文件类型一致的 `content-type`、`content-md5`、`digest`、`x-amz-*`、`x-goog-*` 和 `x-ms-*`。Azure Blob 地址未提供 `x-ms-blob-type` 时，MuxSense 会补充 `BlockBlob`。上传不会转发网关鉴权信息、Cookie 或客户端提供的 Host 头。
