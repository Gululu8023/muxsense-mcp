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

音频与视频均须使用本地普通文件。符号链接、目录、空文件、超出大小限制的文件，以及 Windows 的 UNC 路径、设备路径和备用数据流均会被拒绝。授权前只检查路径和文件属性，并按准确 Base64 长度及 MIME、JSON-RPC 请求 ID、协议封套和尾部换行核算 `MAX_MCP_OUTPUT_BYTES`。输出过大的独立音频在确认和读取内容前拒绝，不截断、不重编码、不使用 FFmpeg。每次新的文件操作都需要用户在表单中明确批准，工具参数不能代替用户授权。

## video_get_metadata

视频工具需要同时配置 `GATEWAY_BASE_URL` 和 `GATEWAY_API_KEY`。上传新视频时传入 `path`，继续查询时只传 `video_id`，两项不能同时提供。

```json
{"path":"/absolute/path/video.mp4"}
```

支持 MP4、MOV、WebM 和 MKV。使用 `path` 上传时可指定 `mime_type`，分别为 `video/mp4`、`video/quicktime`、`video/webm` 或 `video/x-matroska`。

1. 仅一次确认，同时授权将文件名、大小和媒体类型发送至已配置网关，以及将原视频直传指定签名存储。表单显示完整本地路径、格式与大小，不显示 URL、域名、签名或资源 ID，并说明后续内容交给当前客户端和模型。必须明确接受且 `approve: true`，工具参数不能代替或复用授权。批准前不会发送网关请求或读取文件内容。
2. 上传成功后，MuxSense 确认上传并查询处理状态。工具以 MCP 文本块返回包含 `video_id`、状态及可用元数据的 JSON。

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
| `cursor` | 可选，只接受返回 `next_call` 中的网关 `vc_` 令牌。续页须保持原时间窗、帧率、分辨率及 modalities（含顺序）不变，每个令牌只能使用一次。 |
| `modalities` | 默认同时读取画面和音轨。仅需画面时使用 `["frames"]`，仅需音轨时使用 `["audio"]`。不能传空数组或重复值。 |

工具按网关返回的顺序交付 MCP 文本、图像和音频内容块。图像支持 JPEG、PNG、WebP 和 GIF，音频类型与 `audio_read` 相同。媒体采用内联 Base64 编码。每次最多返回 128 个内容块，其中最多 60 帧图像，每个文本块最多 262144 个字符。

每次调用**只返回一页媒体**，也可能只有音频。首个文本块是 JSON 元信息，包含 `has_more` 和 `next_call`（下次 `video_view` 的完整参数或 null）。画面与音轨的原时间标签保持顺序。完整分析时按 `next_call` 继续，直到 `has_more=false`，也允许提前停止。始终复用同一视频 ID，不重新上传。

新网关通过 `next_cursor` 与 `next_call` 续读官方下一页，**原始读取参数必须完全不变**，包括 modalities。首个摘要同时提供续读指引。只允许顶层网关 `vc_` 令牌，上游真实游标不会离开网关。令牌绑定 clientKey、视频、OAuth 身份及原参数，有效期不超过视频，并在发送前原子消费。鉴权、过期／已消费游标和参数不匹配错误原样作为错误处理，不会静默重读首页。

只有旧网关或明确无可用游标时，才按“请求起点 + 累计实收帧数 /（fps 或默认 1）”计算下一页时间，保留终点、帧率及分辨率，仅请求画面。旧网关首条文本中的 `next_cursor` 仅作更多内容提示，在校验及输出前移除，不发送给网关。嵌套 JSON 和明文游标赋值仍拒绝。两条路径都保留源帧对齐与浮点误差校验，拒绝跳帧、重复采样及无进展分页。

官方音轨与画面可以分开分页。例如一个 60 秒窗口可依次返回 5 帧加 `[0,30)` 音轨、5 帧加 `[30,50)`、零帧加 `[50,60)`。画面或音轨仍有进展时都应继续 `next_call`，不能因画面已齐便结束混合读取。纯音轨请求也按官方游标每次读取一页。

每个音频块紧邻的前置文本 `Audio [0.000s, 10.000s]` 描述其**绝对时间**区间，也接受右开括号 `)`。页面的 `window_seconds` 会重复原请求窗，不能据此证明音频已完整。工具按在途链累计实际交付区间的并集，仅容许毫秒标签舍入误差。首个 JSON 用 `audio_coverage` 区分 `complete`、`partial`、`unknown`，列出累计 `audio_ranges` 与全部已知 `audio_missing_ranges`。`audio_status: "partial"` 表示已返回的音轨仍不完整。即使网关已到末页，缺口也会保留明确取音待办，不会静默结束。

画面帧数以请求终点与有效 `video_duration_seconds` 中较早者为限。音轨校验与覆盖使用原请求时间窗，只能由大于窗口起点的可靠 `duration_seconds` 文件总时长收紧。画面先结束不能截短音轨，也不能证明音轨已完整。已知音轨边界随游标及共享补音进度保留，续页缺少摘要时仍有效。总时长不能扩大原请求范围，也不能替代实际返回的音轨区间证明覆盖；音轨标签容差仍为 1 毫秒。

新音频块保持原字节与原顺序交付。已完全覆盖的块及其紧邻明确音轨标签会被过滤，其他说明保留。部分重叠但仍含新声音的块会整块返回并标记 `audio_overlap`，不会裁剪或丢弃缺少的部分；乱序块按实际区间累计。MuxSense 不在本地转录、解码、拼接或重新编码音频。

首个 pending 混合页最多补取一次**原时间窗**音轨，不额外读取画面。补音本身可能分多页，其独立 `vc_` 游标和完整 `audio_next_call` 会被保留，仅与可唯一匹配的未完成混合链共享区间记录；独立纯音轨新读不会继承其他纯音轨分页状态，多条独立候选链也不互相标记完成。主游标仍有进展时优先继续主游标。画面已齐且主页面仅重复已有部分音轨时，转向已保留的独立补音游标或首个缺口待办，不继续无进展的主游标。补音页若只重复已由主链交付的音轨，会转向首个未覆盖区间，不继续无进展令牌。补音令牌在发送前即解除共享待办引用，超时、响应校验失败或输出超限后不会再次提示使用可能已消费的令牌，只按实际交付区间恢复。全部缺口始终可见。较短缺口补读的摘要描述其自身窗口，调用方须保留原缺口列表并逐一完成，不能将一次较短窗口结束当作整个原窗已完整。此前补全的音轨不会在后续混合页重复发送。

`pending` 表示未知，不能当作静音。音轨无法与画面共用输出预算时保留独立待办，不会提前记为已交付。纯音轨 pending 不自动追逐空游标；相同 pending 待办最多重试三次，之后缩短窗口。不可用音频给出说明，不重复相同请求。补音遇 `video_expired`、HTTP 401/403 立即返回错误。时间回退路径继续读取仅画面的尾窗，调用方需保留原窗音轨待办。

旧网关没有音轨标签时，带有效整窗元信息、无分页的单音频块保留完整音轨兼容路径。多个无标签块全部原样保留，不会因首块被误认作整轨而过滤其他块。无法证明的覆盖明确标为 `audio_coverage: "unknown"` 和 `audio_unverified`，不得推断为完整；连续无标签分页无法证明新覆盖时安全报错，不会无限续读。此时应缩短窗口或使用提供音轨时间标签的网关。

例如新旧网关对 `[0,7.792)`、2 fps 的读取，可在四次 MCP 调用中依次交付 5+5+5+1 帧，并在首调用只交付一次原窗完整音轨。每次不再自动合并所有画面页。没有分页协议的网关仍只发一次请求，在必须的 JSON 摘要后保留原有内容块。

`MAX_RESPONSE_BYTES` 约束单页请求及补音的累计网络响应；`MAX_MCP_OUTPUT_BYTES` 独立约束最终完整 JSON-RPC 响应的 UTF-8 字节数，包含请求 ID、封套及换行。单页最多 60 帧，最终最多 128 块。视频输出过大时，明确提示使用同一 ID 缩短窗口、降低帧率或分辨率，或单独读取音轨。长视频仍需分窗，不扩大请求范围或在本地解码。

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

取得上传凭据后，MuxSense 向 `upload_url` 单独发起 HTTPS PUT，按文件大小设置 `Content-Length`，流式发送原始文件。签名地址不会出现在 MCP 返回内容或日志中。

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
{"video_id":"video_0123456789abcdef0123456789abcdef","has_more":false,"content":[{"type":"text","text":"Gateway-provided text"},{"type":"image","mimeType":"image/jpeg","data":"<raw Base64>"},{"type":"audio","mimeType":"audio/wav","data":"<raw Base64>"}]}
```

新网关在顶层 `video_id`、`content` 之外返回 `has_more` 与 `next_cursor`（`vc_` 令牌或 null）。续页使用完全相同的原读取参数，再加入 `cursor: next_cursor`。首条 JSON 文本可含画面／音轨元信息，但不含上游游标。MuxSense 拒绝原始、冲突及立即重复的令牌。旧网关缺少可用顶层游标时保留时间续读；旧式内嵌游标在文字校验及输出前移除，不转发给网关。

仅保留固定安全网关错误码 `video_expired`、`video_not_ready`、`video_media_limit_exceeded`、`video_cursor_invalid`、`video_cursor_parameters_mismatch`，不显示任意上游消息。HTTP 413、`video_media_limit_exceeded` 或读取超过 `MAX_RESPONSE_BYTES` 时，提示保留视频 ID，缩短窗口、降低帧率或分辨率，或单独读取音轨，不需重传。

媒体数据不接受 Data URL 前缀。MuxSense 拒绝未请求的媒体类型、签名信息、外部链接、无效编码及超出限制的响应。网关还须校验视频有效期、就绪状态和请求的时间范围。

## 故障处理

| 情况 | 处理方式 |
| --- | --- |
| 用户拒绝、取消或无法展示确认表单 | 操作停止，文件内容不会被读取或上传，也不会向网关或存储发送请求。确认客户端支持交互式表单后再试。 |
| 授权后或传输期间文件发生变化 | 停止后续确认。已发送的数据无法撤回，请检查网关状态，并在文件稳定后重新授权。 |
| 状态为 `processing` | 保留 `video_id`，只用该 ID 调用 `video_get_metadata`。 |
| 上传成功后确认超时、网络中断或收到 HTTP 408、429、5xx | 若错误提示提供可恢复的 ID，使用该 ID 再次确认，避免重传文件。 |
| PUT 失败或上传响应丢失 | 上传结果可能无法确定。请先检查网关状态，再决定是否重新授权上传。 |
| 状态为 `failed` 或 `expired` | 停止轮询。核对密钥、账号权限和资源有效期，需要重新上传时再次取得用户授权。 |
| 读取或补音遇 `video_expired` | 停止，不重试同一 ID。任何新上传仍须重新取得人工授权。 |
| 游标续读超时、失败或响应丢失 | 网关可能已经消费该游标。不得重放、自动重读首页或重新上传。保留同一视频 ID，核对错误后，从已验证的画面进度显式发起新的较短时间窗，不带 cursor。鉴权错误须先修复权限。 |
| 片段尚未就绪或响应过大 | 查询处理状态，或缩短时间段、降低帧率、分别读取画面和音轨。 |

游标进度与音轨已交付区间仅在内存中限量保留（最多 256 个续页令牌、一小时），不保存持久会话。进程重启后，网关游标仍可在其有效期内续读，可从时间标签恢复画面偏移；此前区间覆盖记录会丢失，客户端须保留音轨时间标签及未完成待办，避免将已收到的区间再次送给模型。

MuxSense 不持久保存授权记录或上传任务。后续需要查询时，请在客户端保留视频 ID。取消调用会终止本地操作，已由上游开始的处理仍可能继续。
