# MuxSense 工具与网关接口

[English](tools.md) · [快速开始](../README.zh-CN.md) · [配置参考](configuration.zh-CN.md) · [GitHub 仓库](https://github.com/Gululu8023/muxsense-mcp)

MuxSense 的视频功能遵循 [MuxRelay 视频接口规范](https://github.com/Gululu8023/muxrelay/blob/main/docs/api.md#video-media-api)。前三节介绍客户端调用的 MCP 工具。开发兼容网关时，请参阅[网关接口](#网关接口)。

## audio_read

无须配置网关。传入文件的本地绝对路径，Windows 路径须带盘符，例如 `D:/Media/recording.wav`。

```json
{"path":"/absolute/path/recording.wav"}
```

支持 WAV、MP3、FLAC、OGG、AAC、M4A 和 WebM。可用 `mime_type` 显式指定 `audio/wav`、`audio/mpeg`、`audio/flac`、`audio/ogg`、`audio/aac`、`audio/mp4` 或 `audio/webm`。文件仍须通过文件头校验，实际编码须由客户端和模型支持。

授权表单会显示规范化后的路径、大小以及接收方。用户确认后，MuxSense 将原始音频完整返回给客户端。此步骤不向视频网关发送请求。客户端可能将音频发送给当前模型服务商。

```json
{"content":[{"type":"audio","mimeType":"audio/wav","data":"<raw Base64>"}]}
```

音频与视频均须使用本地普通文件。符号链接、目录、空文件、超出大小限制的文件，以及 Windows 的 UNC 路径、设备路径和备用数据流均会被拒绝。授权前只检查路径和文件属性。每次新的文件操作都需要用户在表单中明确批准，工具参数不能代替用户授权。

## video_get_metadata

视频工具需要同时配置 `GATEWAY_BASE_URL` 和 `GATEWAY_API_KEY`。上传新视频时传入 `path`，继续查询时只传 `video_id`，两项不能同时提供。

```json
{"path":"/absolute/path/video.mp4"}
```

支持 MP4、MOV、WebM 和 MKV。使用 `path` 上传时可指定 `mime_type`，分别为 `video/mp4`、`video/quicktime`、`video/webm` 或 `video/x-matroska`。

1. 第一次确认允许将文件名、大小和媒体类型发送至网关，以创建视频资源。
2. 第二次确认显示存储服务的目标地址，用户批准后才读取原始视频并直接上传。拒绝第二次确认时，网关可能已创建一条未使用的记录。
3. 上传成功后，MuxSense 确认上传并查询处理状态。工具以 MCP 文本块返回包含 `video_id`、状态及可用元数据的 JSON。

```json
{"content":[{"type":"text","text":"{\"video_id\":\"video_0123456789abcdef0123456789abcdef\",\"status\":\"ready\",\"metadata\":{\"duration_seconds\":20}}"}]}
```

元数据仅保留上游实际提供且格式有效的时长、分辨率、帧率、音轨标记、声道数、采样率、容器格式和媒体类型。字段缺失时不推断具体值。

若视频仍在处理，使用原 ID 继续查询即可。该操作不会再次读取或上传本地文件。

```json
{"video_id":"video_0123456789abcdef0123456789abcdef"}
```

`video_id` 由网关生成，长度为 1 至 128 个字符，可包含 ASCII 字母、数字、下划线和连字符。MuxRelay 将视频 ID 与创建时的 Client Key 及上游账号绑定。ID 自创建起一小时内有效，查询不会延长有效期。

## video_view

状态为 `ready` 后，可使用原视频 ID 读取指定片段。以下示例请求前 20 秒的画面与音轨，每秒 2 帧，共请求 40 帧。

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

| 参数 | 说明 |
| --- | --- |
| `video_id` | 必填，使用创建视频时返回的 ID。 |
| `start_seconds`、`end_seconds` | 必填，起点不得小于 0，终点须大于起点。单次时长不超过 `MAX_CLIP_SECONDS`，最长 60 秒。 |
| `fps` | 可选，须大于 0 且不超过 30。时长与帧率的乘积向上取整后不得超过 60。 |
| `resolution` | 可选，接受 1 至 4096 的整数或上游支持的名称。名称最长 32 个字符，允许 ASCII 字母、数字、下划线及连字符。 |
| `modalities` | 默认同时读取画面和音轨。仅需画面时使用 `["frames"]`，仅需音轨时使用 `["audio"]`。不能传空数组或重复值。 |

工具按网关返回的顺序交付 MCP 文本、图像和音频内容块。图像支持 JPEG、PNG、WebP 和 GIF，音频类型与 `audio_read` 相同。媒体采用内联 Base64 编码。每次最多返回 128 个内容块，其中最多 60 帧图像，每个文本块最多 262144 个字符。长视频请分段请求。

## 网关接口

以下三个接口都使用 `POST`、`Content-Type: application/json` 和 `Authorization: Bearer <GATEWAY_API_KEY>`。示例以 `/v1` 为 API 前缀。网关负责鉴权、资源归属、上游账号选择及处理状态管理。

### 创建资源

`POST /v1/media/videos` 对应 `VIDEO_CREATE_PATH`。客户端只向网关提交文件描述和模型名称。

```json
{"filename":"video.mp4","size_bytes":12345,"mime_type":"video/mp4","model":"gpt-6.3-astra"}
```

网关返回视频 ID、签名上传地址及上传所需的请求头。

```json
{"video_id":"video_0123456789abcdef0123456789abcdef","upload_url":"https://storage.example/signed-upload","upload_headers":{"content-type":"video/mp4"}}
```

用户确认存储目标后，MuxSense 向 `upload_url` 单独发起 HTTPS PUT，按文件大小设置 `Content-Length`，流式发送原始文件。签名地址不会出现在 MCP 返回内容或日志中。

### 确认上传和查询状态

`POST /v1/media/videos/{video_id}/complete` 对应 `VIDEO_COMPLETE_PATH`，请求体为 `{}`。网关须允许使用相同 ID 重复查询。以下分别为处理中和就绪时的响应示例。

```json
{"video_id":"video_0123456789abcdef0123456789abcdef","status":"processing"}
```

```json
{"video_id":"video_0123456789abcdef0123456789abcdef","status":"ready","metadata":{"duration_seconds":20}}
```

响应中的 ID 必须与请求一致。`status` 只接受 `processing`、`ready`、`failed` 或 `expired`。可选字段 `metadata` 须为对象。

### 读取片段

`POST /v1/media/videos/{video_id}/read` 对应 `VIDEO_READ_PATH`。视频 ID 只放在 URL 路径中。

```json
{"start_seconds":0,"end_seconds":20,"fps":2,"resolution":720,"modalities":["frames","audio"]}
```

响应须包含匹配的 `video_id` 和有序的 `content` 数组。下例中的 Base64 占位符仅用于展示字段格式。

```json
{"video_id":"video_0123456789abcdef0123456789abcdef","content":[{"type":"text","text":"Gateway-provided text"},{"type":"image","mimeType":"image/jpeg","data":"<raw Base64>"},{"type":"audio","mimeType":"audio/wav","data":"<raw Base64>"}]}
```

媒体数据不接受 Data URL 前缀。MuxSense 拒绝未请求的媒体类型、签名信息、外部链接、无效编码及超出限制的响应。网关还须校验视频有效期、就绪状态和请求的时间范围。

## 故障处理

| 情况 | 处理方式 |
| --- | --- |
| 用户拒绝、取消或无法展示确认表单 | 操作停止，文件内容不会被读取或上传。确认客户端支持交互式表单后再试。 |
| 授权后或传输期间文件发生变化 | 停止后续确认。已发送的数据无法撤回，请检查网关状态，并在文件稳定后重新授权。 |
| 状态为 `processing` | 保留 `video_id`，只用该 ID 调用 `video_get_metadata`。 |
| 上传成功后确认超时、网络中断或收到 HTTP 408、429、5xx | 若错误提示提供可恢复的 ID，使用该 ID 再次确认，避免重传文件。 |
| PUT 失败或上传响应丢失 | 上传结果可能无法确定。请先检查网关状态，再决定是否重新授权上传。 |
| 状态为 `failed` 或 `expired` | 停止轮询。核对密钥、账号权限和资源有效期，需要重新上传时再次取得用户授权。 |
| 片段尚未就绪或响应过大 | 查询处理状态，或缩短时间段、降低帧率、分别读取画面和音轨。 |

MuxSense 不持久保存授权记录或上传任务。后续需要查询时，请在客户端保留视频 ID。取消调用会终止本地操作，已由上游开始的处理仍可能继续。
