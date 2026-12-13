# PostgreSQL 备份与恢复验证

## 备份行为

`backup` profile 使用 `pg_dump -Fc` 生成可移植归档，先以 `pg_restore --list` 检查，再生成 SHA-256 sidecar。每日归档保留 7 天；每七天至少形成一份 weekly，保留 4 周；每 31 天至少形成一份 monthly，保留约 6 个月。保留后的本地树同步到固定的 `huaixu/...` COS 前缀，`--delete` 只作用于该受保护前缀。

脚本在以下任一条件下安全失败且不上传/删除：数据库或 COS 配置缺失、secret 文件不可读、桶名/地域/前缀格式不合法、未确认桶为私有、未提供精确删除确认串，或本地没有有效 dump。COS bucket 应启用版本控制，并保持私有访问；CAM 凭据只授予该 bucket/prefix 的列举、上传、读取和删除对象权限。启用版本控制时，还必须配置非当前版本和删除标记的生命周期，并把它们纳入 7 日/4 周/6 月保留验收；否则 `sync --delete` 后的历史版本会继续占用存储并超出声明的保留边界。

在 `deploy/.env.production` 中配置：

```dotenv
COS_BUCKET=your-private-bucket-APPID
COS_REGION=ap-guangzhou
COS_PREFIX=huaixu/postgres-v2
COS_PRIVATE_BUCKET_CONFIRMED=true
COS_RETENTION_DELETE_CONFIRM=huaixu-backup-retention-v1
```

仓库中的 production env 示例刻意保留 `false`/`unset` 拒绝态。只有实际核实私有 ACL、CAM 前缀范围和生命周期后，才在未跟踪的真实 env 文件中设置上面的两个确认值。

秘密值仅放在 `deploy/secrets/cos_secret_id` 和 `deploy/secrets/cos_secret_key`。手工测试：

```bash
bash ./ops/run-backup.sh deploy/.env.production
bash ./ops/run-restore-verify.sh deploy/.env.production
```

恢复验证会从 COS 重新下载最新 daily dump 与 sidecar、校验 SHA-256，并恢复到独立的 `verify-db` 临时数据库；它拒绝连接其他主机名或非验证库名。成功标准是 `pg_restore --exit-on-error` 完成且恢复库至少含一个 public table。

## 定时任务

将 `ops/systemd/` 中四个 unit 安装到 `/etc/systemd/system/`，让 `/opt/huaixu/current` 指向当前代码，让 `/opt/huaixu/shared/deploy.env` 指向生产非秘密环境文件，然后执行：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now huaixu-backup.timer huaixu-restore-verify.timer
systemctl list-timers 'huaixu-*'
```

每日查看 backup service 最后状态；每周恢复验证必须成功。任何连续失败都应阻止下一次应用发布，直到重新获得一份已验证备份。
