# MuxSense 配置参考

[English](configuration.md) · [快速开始](../README.zh-CN.md) · [工具与接口](tools.zh-CN.md) · [MuxRelay 接入指南](https://github.com/Gululu8023/muxrelay/blob/main/deploy/README.md#muxsense-mcp)

`muxsense-mcp@latest` 跟随 npm 的 `latest` 发布标签，可能与最近发布的版本不同。发布者更新标签后，需重启 MCP 进程以使用标签对应的版本。旧配置若固定了版本号，需先手动改为 `muxsense-mcp@latest`。

## 仅使用音频

支持 `mcpServers` 的客户端可直接使用以下配置。MuxSense 会提供 `audio_read`，模型服务的身份验证仍由客户端负责。客户端需要支持 MCP 交互式表单和音频内容。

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

## 通过 MuxRelay 使用视频

视频工具需要网关的 **API 地址**和 **Client Key**。通用 JSON 和 Codex TOML 示例见[接入 MuxRelay](../README.zh-CN.md#接入-muxrelay)。Codex 在 Windows 和其他系统均可通过以下配置直接启动 npx。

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

将示例地址替换为实际网关地址，并在启动 Codex 的环境中设置 `GATEWAY_API_KEY`。`env_vars` 负责将该变量传给 MuxSense。Codex 的登录设置不会自动提供 MCP 密钥。若使用 JSON 配置，请先确认客户端是否支持展开 `${GATEWAY_API_KEY}`。不支持时，请通过客户端的密钥管理功能或个人配置文件提供密钥，切勿将真实密钥提交至仓库。

更改环境变量后请重启客户端。若只显示 `audio_read`，请检查进程是否同时收到地址和密钥。若已显示三个工具但视频调用失败，请核对网关是否支持 [MuxRelay 视频接口](https://github.com/Gululu8023/muxrelay/blob/main/docs/api.md#video-media-api)、上游账号权限以及创建视频时使用的模型。`GATEWAY_MODEL` 不会切换当前对话模型。

## 环境变量

MuxSense 从进程环境读取配置，不自动加载 `.env` 或查找客户端登录凭据。参数无效时，进程停止启动，仅通过标准错误输出通用提示。服务本身不接受命令行配置参数。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GATEWAY_BASE_URL` | 未设置 | 公网、内网、域名和本机网关均支持 HTTP 或 HTTPS。保留路径前缀，地址不得包含用户名、密码、查询参数或片段。 |
| `GATEWAY_API_KEY` | 未设置 | 网关 Client Key，长度为 1 至 8192 个不含空白的可打印 ASCII 字符。仅向网关发送。 |
| `ALLOW_STORAGE_FAKE_IP` | `true` | 只接受 `true`/`false`。默认接受 HTTPS 存储域名在 `198.18.0.0/15`（198.18/198.19）的 DNS 回答。设为 `false` 可恢复仅接受公网地址。Fake-IP 字面量、localhost 名称及混入其他非公网的 DNS 结果仍拒绝。 |
| `GATEWAY_MODEL` | `gpt-6.3-astra` | 创建视频时供网关选路和校验权限，不会切换对话模型。长度为 1 至 200 个字符，允许 ASCII 字母、数字和 `._:/-`。 |
| `VIDEO_CREATE_PATH` | `media/videos` | 创建上传凭据的相对路径。 |
| `VIDEO_COMPLETE_PATH` | `media/videos/{video_id}/complete` | 确认上传和查询状态的相对路径。 |
| `VIDEO_READ_PATH` | `media/videos/{video_id}/read` | 读取视频片段的相对路径。 |
| `MAX_AUDIO_BYTES` | `20971520` | 音频大小上限，允许 1 至 104857600 字节。音频完整返回。 |
| `MAX_VIDEO_BYTES` | `536870912` | 视频大小上限，允许 1 至 8589934592 字节。视频以 64 KiB 为单位流式上传。 |
| `MAX_RESPONSE_BYTES` | `33554432` | 每次远程响应的大小上限，含上传响应，允许 1024 至 33554432 字节。video_view 的单页画面及有界原窗补音共享此网络预算。 |
| `MAX_MCP_OUTPUT_BYTES` | `7340032` | 完整 MCP JSON-RPC 工具响应的 UTF-8 字节上限，允许 1024 至 33554432 字节，包含请求 ID、协议封套和尾部换行，与网络响应预算独立。 |
| `MAX_CLIP_SECONDS` | `60` | 单次视频读取时长上限，允许 1 至 60 秒。 |
| `REQUEST_TIMEOUT_MS` | `60000` | 单次请求的总时限，含 DNS 解析、连接和数据传输，允许 100 至 600000 毫秒。 |
| `PROCESSING_TIMEOUT_MS` | `120000` | 处理状态轮询时限，允许 0 至 3600000 毫秒。设为 0 时仅确认一次。已发出的请求仍有独立时限。 |
| `POLL_INTERVAL_MS` | `1000` | 轮询间隔，允许 100 至 60000 毫秒。 |
| `CONSENT_TIMEOUT_MS` | `300000` | 每次用户确认的等待时限，允许 100 至 1800000 毫秒。 |

三个接口路径均从网关地址的现有前缀开始拼接。路径段可使用 ASCII 字母、数字、下划线和连字符，以 `/` 分隔。确认和读取路径都必须恰好包含一个 `{video_id}`。不允许以斜杠开头，也不接受绝对地址、点号、查询参数、百分号编码或 URL 片段。

例如，网关地址为 `https://gateway.example/team/v1` 时，默认创建地址为 `https://gateway.example/team/v1/media/videos`。

## 超时与存储安全

- 客户端的工具调用时限应覆盖人工确认、上传和轮询所需的总时间。可缩短轮询时限，收到 `processing` 后再使用 `video_id` 查询进度。
- Base64 编码会使媒体体积增加约三分之一。若输出过大，使用同一视频 ID 缩短窗口、降低帧率或分辨率，或分别读取音轨。独立音频在确认和读取内容前，按 `4 * ceil(文件字节数 / 3)` 加 MIME、结果及协议封套核算准确输出大小。音频不截断、不重编码、不使用 FFmpeg。
- 显式配置的网关无论公网、内网、域名还是本机均支持 HTTP 和 HTTPS。网关返回的签名存储地址必须使用 HTTPS，接受公网解析及下节所述的受限 Fake-IP DNS 网段，兼容模式默认开启。MuxSense 对每次连接固定解析结果，校验证书，拒绝重定向。
- 上传请求头仅允许与文件类型一致的 `content-type`、`content-md5`、`digest`、`x-amz-*`、`x-goog-*` 和 `x-ms-*`。Codex 签名上传不按存储域名判断。创建上传凭据时补充缺失的 `x-ms-blob-type: BlockBlob`，实际 PUT 时生成新的 UUID v4 `x-ms-client-request-id`，保留上游已有值。明确使用 AWS/GCS 签名头或签名参数（`x-amz-*`、`x-goog-*`、`AWSAccessKeyId` 或 `GoogleAccessId`）时不补充这两个默认头。`Content-Length` 始终使用已授权文件的准确大小。上传不会转发网关鉴权信息、Cookie 或客户端提供的 Host 头。
- 存储错误仅显示固定安全错误码。对于 `MissingRequiredHeader`，受限 XML 响应还可指出 `x-ms-blob-type`、`x-ms-client-request-id`、`Content-Length`、`Content-Type` 或 `x-ms-version`，其他头名称、头值和响应详情均不显示。

### Fake-IP DNS 兼容

HTTPS 存储**域名**默认接受公网 DNS 回答和常用的 `198.18.0.0/15` Fake-IP 网段，用于兼容本地 Fake-IP DNS／代理，并以信任该本地 DNS／代理为前提。设 `ALLOW_STORAGE_FAKE_IP=false` 可关闭此例外，恢复仅接受公网地址。源码热重载时，缺少该字段的早期运行配置使用新默认值。已包含 `false` 的运行配置保持关闭，不会被覆盖。

全部 DNS 回答只能包含公网地址和／或上述 Fake-IP 范围，混入任一私网、回环、链路本地或其他保留地址即拒绝。Fake-IP 例外不适用于任何直接 IP URL（含 Fake-IP 字面量）。localhost 名称、HTTP 存储、URL 凭据及重定向仍拒绝。请求继续固定已验证的 DNS 地址，TLS 校验原存储域名和证书，且不转发网关凭据或 Cookie。该选项不是通用私网存储放行，也不改变已配置网关的网络规则。更改此启动环境设置需要新进程。

## 开发源码热重载

使用已安装依赖的本地工作副本，将 MCP 客户端入口设为 `scripts/dev.cjs` 的绝对路径，并使用固定的 TypeScript 运行器。其余环境设置保持不变。

```sh
npx -y tsx@4.23.16 /absolute/path/muxsense-mcp/scripts/dev.cjs
```

Windows 下 Codex 同样使用 `command = "npx"` 和 `args = ["-y", "tsx@4.23.16", "D:/Projects/muxsense-mcp/scripts/dev.cjs"]`。其他 MCP 客户端需要命令解释器时，可用 `command = "cmd"` 和 `args = ["/d", "/c", "npx", "-y", "tsx@4.23.16", "D:/Projects/muxsense-mcp/scripts/dev.cjs"]`。开发入口不进入 npm 安装包，正常 CLI 不加载开发源码。

每次调用前检查 `src` 内 JavaScript、TypeScript 和 JSON 文件的内容。源码变更后，下一次调用切换到新回调，已开始的调用继续使用原实现。stdio、MCP 会话、初始化和交互表单保持连接。加载失败只返回固定脱敏提示，不输出源码错误详情，不重放任何操作。修正源码后再发起下一次需要的调用。

修改工具 schema、工具名称或可用性、初始化说明、启动环境或配置、依赖以及开发入口本身后，需要重启 MCP 服务。

最终输出守卫同时覆盖成功和失败的工具结果。若异常巨大的请求 ID 导致简短错误也无法装入预算，保留 ID 与连接，仅返回最小有效工具错误，不修改传输协议。早期已运行的开发进程在源码热重载后使用共享的 7 MiB 默认值；加载不同环境值或更改客户端看到的工具 schema 后仍需重启。
