# 单机容器化部署与切换

## 目标拓扑

生产链路固定为：Cloudflare 代理与边缘 HTTPS → 主机 443 → 非特权 Nginx → Nest API → PostgreSQL。只有 `edge` 发布主机端口；API、正式数据库、验证数据库都只在 Compose 网络内可见。候选环境默认仅绑定 `127.0.0.1:18443`，不会接管当前线上流量。

当前部署契约要求应用代码同时满足：Prisma datasource 为 `postgresql` 且存在已提交的初始 migration；Nest 使用 `/api` 全局前缀；`GET /api/health/live` 在进程存活时返回 200；`GET /api/health/ready` 仅在数据库可用时返回 200，否则返回 503。在这些条件满足前，migration 或健康检查会阻止候选 API/edge 启动。

## 准备候选环境

1. 安装 Docker Engine 与 Compose v2.33.1 或更高版本（网络出口使用 `gw_priority`），确认主机有足够磁盘容纳一个新数据库卷及备份卷。
2. 从 `deploy/.env.candidate.example` 复制本地 `deploy/.env.candidate`，填写非秘密配置。候选端口保持 `127.0.0.1:18443`。和风天气允许暂不配置：此时 `QWEATHER_API_HOST`、`QWEATHER_PROJECT_ID`、`QWEATHER_KEY_ID` 全部留空，并且不设置 `QWEATHER_PRIVATE_KEY_FILE`，规则分析与腾讯地图仍可独立工作，天气覆盖状态返回 `not_configured`。
3. 按 `deploy/secrets/README.md` 创建未跟踪的 secret 文件；普通 Compose 主机需让这些文件使用 `SECRET_GID` 指定的共享组并设为 `0640`，容器通过只读 supplemental group 访问。如果启用和风天气，必须一次性填写上面三个非秘密值，并将 Ed25519 私钥原样写入 `deploy/secrets/qweather_private_key`，再令 `QWEATHER_PRIVATE_KEY_FILE=./deploy/secrets/qweather_private_key`；任何半配置都会让 API 在启动前明确失败。Compose 文件、env 文件和镜像中不得出现私钥值。
4. 使用 Cloudflare Origin CA 为 `example.com` 签发证书，将证书和私钥放入指定 secret 文件。候选 edge 不启用 AOP，便于在回环地址验收；正式 override 强制 AOP。
5. 先验证模型，再启动：

和风天气的项目、JWT 凭据和专属 Host 分别按[项目与凭据](https://dev.qweather.com/docs/configuration/project-and-key/)、[JWT 鉴权](https://dev.qweather.com/docs/configuration/authentication/)和[API Host](https://dev.qweather.com/docs/configuration/api-host/)准备。`run-with-secrets.mjs` 会校验文件确实为 Ed25519 私钥，并仅向 API 子进程设置 `QWEATHER_PRIVATE_KEY`；不要把私钥转换后写入部署 env 文件。

`migrate` 使用独立入口，只读取 PostgreSQL 连接字段和 `postgres_password`。它不读取或校验微信、腾讯地图、和风天气、Cloudflare 或 COS 凭据，因此可在这些服务尚未开通时先完成 `prisma migrate deploy`。API/edge 启动仍分别要求它们实际使用的配置。

```bash
docker compose --env-file deploy/.env.candidate -f docker-compose.yml config --quiet
docker compose --env-file deploy/.env.candidate -f docker-compose.yml build
docker compose --env-file deploy/.env.candidate -f docker-compose.yml up -d --force-recreate migrate
migration_id="$(docker compose --env-file deploy/.env.candidate -f docker-compose.yml ps --all -q migrate)"
test -n "${migration_id}" && test "$(docker wait "${migration_id}")" = "0"
docker compose --env-file deploy/.env.candidate -f docker-compose.yml up -d api edge
docker compose --env-file deploy/.env.candidate -f docker-compose.yml ps
bash ./ops/candidate-smoke.sh
```

`migrate` 必须以 0 退出；不得使用 `prisma db push` 或 `migrate dev`。验收还需在微信开发者工具中将构建时 API 地址指向候选可达地址，完成登录、行程增删改、节点排序、分析和分享读取，并主动刷新一次智能建议。已经配置和风天气时，确认天气覆盖状态不为 `not_configured`；尚未配置时，确认其明确显示 `not_configured` 且不会生成虚构天气结论。候选数据仅用于验收，不作为正式数据。

## 正式切换（必须再次取得用户确认）

没有用户对正式切换窗口的明确确认，不执行以下操作。确认后仍按顺序执行：

1. 复制并填写 `deploy/.env.production`，令 `APP_VERSION` 为待发布 Git SHA；若和风天气凭据已完成接管，则同步填写候选环境验证过的 Host、项目 ID、凭据 ID 与 `QWEATHER_PRIVATE_KEY_FILE`，否则四项全部保持未配置并按规则/地图模式发布；准备 AOP CA secret，并在 Cloudflare 设置 Full (strict)、Authenticated Origin Pulls 和 `/api/*` 缓存绕过。正式入口稳定后，主机 443 入站仅允许 Cloudflare 官方 IP 范围，范围与 `deploy/edge/cloudflare-real-ip.conf` 每季度核对。
2. 记录当前 edge 的精确停止和恢复命令；不得猜测服务名。确认 443 的当前占用者以及旧服务的恢复测试结果。
3. 在不占用 443 的情况下预构建并启动正式 DB/API：

```bash
docker compose --env-file deploy/.env.production -f docker-compose.yml -f deploy/compose.production.yml config --quiet
docker compose --env-file deploy/.env.production -f docker-compose.yml -f deploy/compose.production.yml build
docker compose --env-file deploy/.env.production -f docker-compose.yml -f deploy/compose.production.yml up -d --force-recreate migrate
migration_id="$(docker compose --env-file deploy/.env.production -f docker-compose.yml -f deploy/compose.production.yml ps --all -q migrate)"
test -n "${migration_id}" && test "$(docker wait "${migration_id}")" = "0"
docker compose --env-file deploy/.env.production -f docker-compose.yml -f deploy/compose.production.yml up -d api
docker compose --env-file deploy/.env.production -f docker-compose.yml -f deploy/compose.production.yml exec api node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>{console.log(r.status);process.exit(r.ok?0:1)})"
```

4. 做一次成功的 COS 备份及恢复验证。随后进入已确认窗口：执行已记录的旧 edge 停止命令，再运行下列命令启动新入口；从 Cloudflare 公网路径连续检查 live、ready、匿名 trips=401，并做微信登录与核心业务闭环。

```bash
docker compose --env-file deploy/.env.production -f docker-compose.yml -f deploy/compose.production.yml up -d edge
```
5. 60 秒内 ready 未稳定通过三次、Cloudflare 返回 52x、微信登录失败或核心写入失败，立即回滚，不继续现场修改。

## 回滚

初次切换回滚只改变入口，不改数据库：用同一组 production Compose 参数执行 `stop edge`，执行事先记录并验证过的旧 edge 恢复命令，再确认公网 `/api` 回到旧服务。新 DB/API 可继续隔离运行以便排查。

禁止执行 `docker compose down -v`、删除 `huaixu-postgres-v2*` 卷或覆盖旧数据目录。新栈、旧栈、上一个镜像及配置至少保留七天。后续无破坏性 schema 变更的发布，可以将 `APP_VERSION` 改回上一 Git SHA 后仅重建 API；涉及收缩/删列的 migration 不做镜像级回滚，必须另开恢复方案。
