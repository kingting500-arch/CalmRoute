# 正式生产验收快照（2026-08-13）

## 生产结论

- `https://example.com/api` 已切换到新 PostgreSQL / Nest API；旧匿名行程暴露已关闭，未登录 `/api/trips` 稳定返回 401。
- Cloudflare 公网入口、宿主 Nginx、容器 edge、API 和 PostgreSQL 串联正常。`/api/health/live` 与 `/api/health/ready` 均为 200，根路径为 404，HTTP 自动 301 到 HTTPS。
- 新 `db`、`api`、`edge` 三个容器均为 healthy、`restart=unless-stopped`；旧 systemd API 和旧 PostgreSQL 已停止，旧配置与数据保留用于 7 天回退。
- `/opt/huaixu/current` 已指向 `/opt/huaixu/candidate`。正式入口的回退配置保存在 `/home/web/conf.d/example.com.conf.pre-v2`。

## 公网与性能

- 公网 10 轮抽样：live 10/10 为 200、ready 10/10 为 200、未登录 trips 10/10 为 401、根路径 10/10 为 404。
- 响应均为 `Cache-Control: no-store`、Cloudflare `DYNAMIC`，无 API 缓存命中；TLS 1.3 与公网证书验证通过。
- 常态公网时延约 210–272 ms；一次连接抖动未复现，追加 10 次 live 均为 217–253 ms。
- 50 个行程 / 150 个节点、10 次预热 + 100 次采样：p50 91.9 ms、p95 162.4 ms、p99 352.2 ms、max 382.3 ms；满足 p95 < 300 ms，隔离测试数据已清理。

## 地图与天气

- 腾讯地图 WebService 已启用。真实地址解析、驾车矩阵与地图来源通勤建议闭环通过；外部刷新小于 7 秒且测试数据/精确缓存键均已清理。
- 和风天气 JWT 已配置到云端，provider 使用 `/weather/v1/daily/{lat}/{lon}`。真实候选刷新结果为 `coverage.weather=complete`、attribution=`qweather`，当日事实完整，端到端约 210 ms，fixture 与精确缓存键已清理。
- 列表和详情查询不会触发腾讯地图或和风天气调用；只有用户主动刷新建议时调用外部服务。

## 本地质量门

- `pnpm lint`、严格 `typecheck`、`pnpm build`、`git diff --check` 均通过。
- 测试共 48 项：shared 5、server 26、client 17，全部通过。
- 服务端连续两次生产构建都生成并启动 `dist/main.js`，健康检查通过且产物哈希一致。
- 小程序主包 801,339 B，分享分包 13,054 B，总包 814,393 B；满足主包 1 MiB、总包 2 MiB 目标。
- 生产依赖审计为 0 critical、0 high，剩余 17 moderate、2 low 的上游传递依赖公告。

## 微信开发者工具

- 打开的项目为独立工作树 `miniprogram-1-codex` / `codex/full-optimization`，原脏工作区未覆盖。
- 冷编译后业务错误为 0，`LazyCodeLoading: true`；首页主行动已实际进入三步新建行程页面。
- 控制台仅有灰度基础库、Chromium SharedArrayBuffer 与 Taro 生成的 WebView `scroll-view padding` 非阻断提示；页面布局不依赖该 padding 属性。
- 视觉批准稿保存在 `docs/design/approved-v1/`，实现未把效果图作为页面背景。

## 备份与回退

- 发布前旧环境完整备份位于 `/opt/huaixu/backups/pre-candidate-20260812T192243Z`。
- 新 PostgreSQL 手工生产备份位于 `/opt/huaixu/backups/manual/huaixu-prod-20260813.dump`，已生成 SHA-256，并通过 `pg_restore --list` 结构校验。
- 自动 COS 镜像首次构建因主机到 GitHub 下载 coscli 连接中断而未启用；本地可恢复备份不受影响。COS 私有桶/CAM 与跨机恢复仍是外部灾备增强项，不影响当前生产服务。

## 发布边界

- 正式后端与公网 API 已上线。微信开发者工具中的正式代码已完成编译与模拟器主路径验收。
- 微信公众平台“上传/提交审核/发布”属于面向第三方的最终发布动作，未在本次自动化中代用户提交。
