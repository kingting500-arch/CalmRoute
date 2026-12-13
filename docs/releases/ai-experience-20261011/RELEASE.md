# 槐序行澜 2.0.2 AI 体验修复发布记录

记录日期：2026-10-11，Asia/Shanghai。此文件记录实际发布状态；原 LOCAL_CANDIDATE.md 与 artifacts/manifest.json 是部署前候选快照。

## 当前结果

用户已明确确认“确认部署并上传 2.0.2”。后端已完成部署与 activate，current 指向 /opt/huaixu/releases/v2-20261011-ai；API 与独立 planning-worker 使用 huaixu-api:v2-20261011-ai，健康且重启计数为 0。微信官方 CLI 已成功上传 2.0.2，平台体验版当前指向与真机效果尚未独立确认。未提交微信审核或正式发布。

## 行为与配置

- 理解和规划实际使用 gpt-6-luna；保留偏好摘要、整体／每天／地点理由，真实地点与用户点名、排除要求联动。
- 已开启 PLANNING_QUOTA_MODE=testing、PLANNING_PROVIDER_DAILY_LIMIT=0，每日生成、理解及服务调用总量不设上限；仍保留每用户 2 个、全局 20 个活动任务与超时、输入／输出、单次上游尝试限制。standard 模式的每日 3 份成功方案配置仍保留，但 testing 路径不应用该限制。
- 保留离线及未保存补充，防止迟到结果覆盖编辑；保存并理解后才允许生成／重试／采用。不确定生成响应沿用幂等标识。
- 推荐资料不足或模型降级明确提示基础安排；负向反馈可以转为可确认的补充要求。

## 已完成验证

本地全量测试 163/163，类型检查、lint、服务端和最终客户端构建通过。隔离 PostgreSQL 业务验证通过 9 组检查，连续生成 5 份及理解 8 次、并发幂等、失败／降级／取消额度与 standard 模式 3 次限制均有证据。

实际部署后端通过 9 项真实 HTTP、独立 worker、GPT-6 Luna、腾讯地图业务检查。仅建立本次临时 QA 用户，验收后已删除，未重放任何不确定付费请求。

| 真实任务 | 状态 | 耗时 | 上游尝试 |
| --- | --- | --- | --- |
| 理解偏好与点名排除 | succeeded | 8.07 秒 | 1 |
| 首次生成 | succeeded | 12.08 秒 | 1 |
| 修改偏好后再次生成 | succeeded | 9.05 秒 | 1 |

共 3 次真实模型任务，均有匹配 gpt-6-luna 的任务记录与 token usage。修改后的偏好、排除地点、推荐理由、采用保存及读取通过；只读不发起模型调用。两份方案均为 partial，含 5 个节点、2 个腾讯地图核验地点，不能将其升级为营业／预约等资料完整保证。本次未定日期生成未查询天气，尚无更新后的真机或完整微信登录流程验收。

独立公网/runtime 检查通过。部署主机清空并禁用代理后直连公网，live／ready 为 200、匿名规划为 401、无效分享为 404，TLS 校验成功；项目 edge 回环 ready 为 200。同一 urllib 客户端默认 User-Agent 得到 Cloudflare 403，改浏览器 User-Agent 后得到 200，curl 两种 User-Agent 均正常；未查看具体 Cloudflare 规则。Windows 直连失败与初次 urllib 403 的原始记录保留，不将其改写为成功。该检查不替代真机验证。

## 包与发布一致性

后端及客户端候选源码包 SHA-256：56ec46299590f9c2516febaa144b2158e8fc0873ad5e13e26ae59cc0a30e099f，216 个源码文件全量哈希及白名单核验通过。

上传准备目录为现有 miniprogram-1-codex。最终 dist 51 个文件逐项哈希保持一致，额外保存的微信包 SHA-256：afc72386e69c3b2c16a4fbdb3bb6aa1cc75c605a65ec0d58e2616f6ee07375d5。原 not-uploaded.zip 是同一构建的部署前候选压缩包，保留原历史名称和 manifest。

部署控制器在源码候选打包后修正了 Compose 可选 profile 的只读校验；实际执行的独立 controller SHA-256 为 aed9efad077052588e0f0ab1b4eec4c2556c9f943d23d253963370c8c3ddbbbe，update-controller.json 与 9 项 controller 检查保留该替换证据。运行时代码与候选源码包没有因此重打包或改变。

## 微信上传结果与验证边界

官方 DevTools 2.01.2510290 Stable，AppID <REDACTED_WX_APPID>，命令明确 --version 2.0.2，第三次尝试显式绑定同一 HTTP 端口完成。前两次在准备阶段 code 10 未发送上传。最终官方日志为“√ upload”，exit 0，无 error，并生成 info-output 回执；上传前后 51 个 dist 文件全量哈希相同。回执只有 size 字段，不含版本或体验版指向，版本证据来自本次唯一完成的官方命令参数与终态。

官方统计主包 958,251 字节、planning 40,435 字节、share 756 字节、总包 999,442 字节；它与本地 dist 原始文件预算统计口径不同。原始 log、info 与安全投影、SHA-256 均保留。官方 QR helper 最后 code 25 超时已结束，没有将它记为登录 SUCCESS；实际有效认证由 AppID 权限检查和上传完成证明。

9 月 23 日历史发布记录显示当时新上传自动覆盖已选体验版，本次只作为预期。无法通过现有工具独立回读平台体验版指向；自动化端口未启用、原生 CUA 不可用、浏览器读取受工具策略阻塞，未为此改设置。需手机重新进入体验版确认 2.0.2，再检查自然补充、偏好结果、测试额度与失败恢复界面。

## 数据、备份与回退

复用既有 huaixu-postgres-v2-candidate 数据卷，Prisma schema 与全部 migration 字节哈希一致：d7fbf0556e75c9999d487fd08fc3e3799ade47c167d1c636025a953d8691c491。未新增迁移。数据库与 edge 容器未替换，切流前数据库 dump 与 catalog 校验通过。

本次控制器回退目标是 9 月 23 日 V2：huaixu-api:v2-20260923-0130，恢复 API、worker 配置与 current 指针。控制器在 ops/release/remote-ai-experience.py，受保护发布状态与备份在 /opt/huaixu/backups/manual/v2-20261011-ai/。本轮未实操回滚；不得用历史 remote-v2.py rollback，它会回到更早 V1。未修改 DNS、系统代理、其他项目服务或凭据存储。

微信平台旧版本直接切回能力尚未验证，已保存“2.0.1-compatible reconstructed rollback”源码及微信包。它基于 Sep23 源码并恢复已存在的 Intl 缺失修复，不是原始 2.0.1 字节快照。14 项相关测试、类型检查、构建及模块检查通过，当前 2.0.2 dist 没有被覆盖。仅有本地恢复包验证，不宣称已在手机或平台实际回退。

## 证据入口

- [完整修复记录](<LOCAL_WORK_DIR>/小程序/槐序行澜_AI体验修复_20261011.md)
- [部署激活](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment/activate.json)
- [真实业务验收](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment/production-live.json)
- [独立公网与运行状态](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment/public-and-runtime.json)
- [微信上传准备](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment/wechat-preparation.json)
- [微信上传完成核验](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment/wechat-upload-verification.json)
- [发布结果清单](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment/release-summary.json)
- [微信恢复包验证](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment/rollback-validation.json)
- [部署控制器检查](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment-controller-validation.json)

没有执行 git commit；原有未提交 V2／2.0.1 工作与本轮修复均保留在最新开发目录。

