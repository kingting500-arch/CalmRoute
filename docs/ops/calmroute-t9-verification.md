# CalmRoute T9 验证记录

**结论**　应用侧验证通过，可以进入 T10 的 Linux Docker 构建和容器联调。未部署到 `production-host`。

| 检查 | 本地结果 |
| --- | --- |
| 工作区 | Windows、Node 24、pnpm 10.33.0 下，`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm qa:web` 全部通过。 |
| Web 与 PWA | 源码和 `dist/index.html` 在 `</body>` 前各有一个指定的官方标签。两种视口、三种语言的六组旅程和离线重载均无控制台错误。Playwright 对官方地址返回本地 `200 application/javascript`，未验证公网统计入账。 |
| API 与迁移 | 仅用数据库和 JWT 文件凭据，在临时 PostgreSQL 15 上应用 4 项迁移。生产入口启动后，健康检查、访客会话、杭州示例克隆、直连 API 的 SSE 六阶段回放和队列心跳通过。API 同进程处理任务，默认并发 2。 |
| 部署配置 | 生产域名与本地 `:80` 两组参数通过 YAML、路径、依赖及凭据挂载静态检查。Chrome 在使用 Caddyfile 响应头的本地预览中通过 CSP、字体、脚本和离线导航检查。Nginx 与 Caddy 分享路径脱敏已静态核对。 |

## T10 容器验收

本机没有 Docker CLI 或 Caddy。以下命令在仓库根目录执行，构建阶段会加载 Linux Prisma 引擎并运行 `caddy validate`。

```sh
docker compose -f deploy/compose.calmroute.yml --env-file deploy/.env.calmroute.example config --quiet
docker compose -f deploy/compose.calmroute.yml --env-file deploy/.env.calmroute.example build
```

按[示例环境文件](../../deploy/.env.calmroute.example)的回环地址配置和[凭据说明](../../deploy/secrets/README.md)启动隔离测试栈。需实测 PostgreSQL 16 就绪、SPA 深链与缓存响应头、SSE 首帧及时到达，以及模拟分享令牌未出现在访问日志中。正式域名的 HTTPS 和活动后台记录留待上线验收。
