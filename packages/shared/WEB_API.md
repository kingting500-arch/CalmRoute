# CalmRoute Web 接入约定

所有路径均以 `/api` 开头。请求和响应类型从 `@huaixu/shared` 导入。时间点使用 RFC 3339，行程日期使用 `YYYY-MM-DD`。可传的 `locale` 为 `zh-CN`、`zh-TW` 或 `en`，省略时默认简体中文。切换语言时在生成、优化、导入和调整请求里显式传入当前语言。中文地点原名保留给地图使用。

## 访客会话

先调用 `POST /api/auth/guest`。浏览器自动管理 `cr_sid`，同一访客再次调用可以更新语言并续期。**包括首次登录在内，每个 Cookie 写请求都要发送 `X-CalmRoute: 1`**。浏览器提供的 Origin 和 Referer 必须与 API 同源。开发环境建议使用同源代理。微信小程序继续使用 Bearer，优先于 Cookie。

```ts
const response = await fetch('/api/auth/guest', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'Content-Type': 'application/json', 'X-CalmRoute': '1' },
  body: JSON.stringify({ locale: 'zh-TW' }),
})
```

成功返回 `GuestAuthResponse`。首次创建按北京时间每天每个 IP 最多 20 次，复用已验证会话不扣次数。限流返回 429。Cookie 有效期 7 天，生产环境或 HTTPS 下启用 Secure。

## 进入行程

| 请求 | 参数与结果 |
| --- | --- |
| `GET /api/demos?locale=en` | 公开返回 `DemoSummary[]`，使用其中的 slug 复制示例。 |
| `POST /api/trips/from-demo/:slug` | 请求体可传 `locale`。返回 `DemoCloneResponse`，包含原行程和已核验的优化预览。示例通勤时间来自固定样例，无需再次请求优化。 |
| `POST /api/import/extract` | 传 `ImportExtractRequest`，正文最多 6000 字符。可用 `destination` 指定查址城市，省略时从正文开头推断。返回 `ImportDraft`，可用 `suggestedStartDate` 预填出发日期。相对日期按上海时区计算，省略年份取上海当年。`timeEstimated` 只标记估算的开始时间。 |
| `POST /api/import/commit` | 传 `ImportCommitRequest`，含草稿 ID、起始日期和确认后的行。天数从 1 开始，时段使用北京时间，`isLocked` 标记固定事项。允许重叠。草稿 24 小时有效，成功提交后消费。 |
| `GET /api/shares/:token` | 公开返回 `ShareView`，含可分享的数据及最近的有效优化指标。景点、用餐、交通和自由活动可含坐标及 `metadata` 中的 `source`、`placeId`、`checkedAt`。所有节点隐藏备注，住宿隐藏坐标及定位元数据。 |
| `POST /api/shares/:token/fork` | 返回 `ShareForkResponse`。复制品有独立节点 ID，沿用公开地点范围，排除私人备注、粘贴原文和原分享令牌。 |
| `GET /api/status` | 公开返回 `GatewayStatus`。最近一小时无调用时成功率与平均延迟为 null，成功率为 0 到 1 的小数。 |

## 优化、应用与撤销

1. 向 `POST /api/trips/:id/optimize` 发送 `OptimizeRequest`。可传 `pace`（`relaxed`、`balanced`、`compact`）及最多 120 字的 `preference`。偏好供模型精修参考，示例和仅求解器模式不调用模型。同一请求的重试复用 `idempotencyKey`。默认等待预览完成，保留旧版的 `ops`、`candidate` 等字段。设置 `stream: true` 立即返回记录，使用 `id` 作为下文的 `optId`。
2. 用 `EventSource` 订阅 `GET /api/trips/:id/optimize/:optId/stream`。从 `onmessage` 的 `data` 解析 `OptStreamEvent`。阶段依次为 `reading → routing → solving → ai_refining → verifying → done`，跳过 AI 会标记 `skipped`。事件有编号，支持 Last-Event-ID 续传。收到 `done` 或 `error` 后调用 `close()`，避免浏览器自动重连。
3. `GET /api/trips/:id/optimize/:optId` 返回 `TripOptimization`。用 `changes` 展示每站的最终变更，勾选值为 `changes[].id`。`appliedOps` 保留可重放的操作。`pending` 表示尚未应用，结果未生成时 `proof` 为 null。没有改进或操作列表为空时不显示应用按钮。
4. 向同一路径的 `/preview` 发送 POST，传 `{ changeIds, locale }`。允许空数组。只读复用方案生成时的路程和天气，返回 `{ proof, valid, blockers }`。勾选无效时展示具体原因并禁用应用。旧的非示例方案若缺少核验数据需重新优化。
5. 向 `/apply` 发送 POST，传 `{ expectedRevision, changeIds, locale }`。兼容旧版非空、从零起算的 `selectedOpIndices`，两种勾选方式只能传一个，全部省略表示全选。服务端刷新路况后再核验，核验失败返回 409 和本地化的 `message`、`blockers`。成功响应 `OptimizationChangeResponse` 包含实际接受的操作、核验结果和新版本号。
6. 向 `/undo` 发送 POST，建议将上一步返回的 `revision` 作为 `expectedRevision`。只允许撤销最近一次未被后续编辑覆盖的应用。应用或撤销后刷新行程。

`TripInsight.comfort.bars` 和 `evaluateSchedule(...).bars` 依次为可行性、通勤、节奏、休息、饭点和出行条件。共享包导出 `COMFORT_WEIGHTS` 与 `weightedComfortScore`，对取整后的六项按 30%、20%、20%、10%、10%、10% 加权后四舍五入。不适用的单项显示为空且不扣分，空行程不显示总分。

生产反向代理需传递原始 Host、HTTPS 协议和客户端地址。当前生产入口按一层代理解析 IP。上线前检查分享路径的访问日志脱敏是否同时覆盖 `/api/share/` 和 `/api/shares/`。

## 工作台与在途模式

以下路径均相对于 `/api/trips/:id`。所有者写请求沿用访客会话和版本校验。

| 请求 | 参数与结果 |
| --- | --- |
| `PATCH /nodes/:nodeId` | 传 `expectedRevision` 和 `isLocked`。解锁后保留预约信息供再次锁定时恢复。完成或跳过时发送含 `executionStatus` 的完整 `metadata`。兼容原有的 `/api/nodes/:nodeId`。 |
| `POST /nodes` | 传 `CreateNodeDto` 和可选的 `expectedRevision`。留白与用餐分别使用 `FREE_TIME`、`DINING`。 |
| `GET /insights` | 返回 `TripInsight`，有效期内通过 `facts` 读取路段、地点和天气。有相邻坐标且缺少有效路线时自动刷新，较慢时先返回已有结果。示例行程不访问外部服务。 |
| `POST /insights/refresh` | 主动刷新并返回含 `facts` 的 `TripInsight`，五分钟内复用刷新结果。 |
| `POST /insights/apply` | 传 `snapshotId`、`recommendationId`、`expectedTripRevision` 和 `idempotencyKey`，工作台仅对 `one_tap` 建议直接应用。 |
| `POST /adjustments/propose` | 兼容 `POST /adjustments`。传 `action`、`expectedRevision`、`idempotencyKey`、`locale` 和可选的 `selectedDate`。文本请求传 `text`，室内替换使用 `replace` 和 `nodeId`。 |
| `POST /adjustments/:changeId/apply` | 传预览的 `expectedRevision`，只应用用户确认的局部变更。撤销使用 `POST /changes/:changeId/undo`。 |
| `POST /share` | 从响应的 `shareToken` 生成同源 Web 链接 `/s/:token`，响应中的 `path` 仍供小程序使用。 |

洞察和优化结果的 `facts.routes[]` 可含 `RouteFact.polyline?: Array<[number, number]>`，表示 GCJ-02 路线坐标 `[lat, lng]`，保留 5 位小数，每段最多 80 个点。无轨迹时省略。优化结果仅返回原行程和方案涉及的路段。

在途顺延使用独立的 `delay30` 动作，传入当前站 `nodeId`、当地日期 `selectedDate` 和点击时刻 `fromTime`（RFC 3339）。客户端与服务端共用 `delayUnlockedNodes`。重连时复用同一幂等键，逐站比对预览时间后再应用。原有 `later` 仍为推迟一小时。
