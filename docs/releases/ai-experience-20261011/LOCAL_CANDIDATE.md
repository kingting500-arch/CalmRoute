# 槐序行澜 AI 体验修复｜2026-10-11

> 此文件是授权部署前的候选快照。后端已在 2026-10-11 部署并激活，实际微信上传和验证状态请读取 [RELEASE.md](./RELEASE.md)。下文“尚未部署”等描述仅代表候选生成时状态。

**本地代码、验证与 2.0.2 候选包已完成。线上仍是旧后端与旧模型，尚未部署、上传体验版或提交微信审核。**

继续使用 [最新开发目录](<LOCAL_LEGACY_REPO>)。保留原 V2／2.0.1 未提交实现，没有切换旧目录、提交代码或覆盖历史发布包。

## 用户反馈与修复结果

| 问题 | 核查结论与本次修复 |
| --- | --- |
| 回答和结果没有 AI 联动 | 线上确实调用过 LLM，但模型理由被替换成通用文字，偏好对候选、时间与结果的影响不够明显。现在保留整体、每天及地点的推荐理由；展示已理解的偏好与原话；美食检索餐饮地点，同行方式、晚出发与旅行感受影响停留和休息时间。 |
| 每天 3 次无法测试 | 新增明确的 testing 模式，取消用户每日生成及理解次数限制，移除隐藏的每日 6 次／单草案 2 次理解限制。标准模式仍可限制每日 3 份成功方案，失败、降级、取消不会占用成功方案额度。 |
| 模型改成 6 Luna | 理解与规划都使用 `gpt-6-luna`。默认配置、部署覆盖与测试配置已更新；既有生产环境显式配置仍是 `gpt-5.6-luna`，需部署时替换。 |
| 补充要求不起作用 | 修复带“补充：”文字无法检索点名地点的问题，保留颐和园／文和友等专名，新增的点名优先进入有限搜索。明确更正会触发重新理解，清理旧推断。 |
| 不想去的地点仍出现 | 具体地点排除进入 profile，候选检索、模型输入、模型输出与调度分别检查。模糊远近、双重否定、饮食或无障碍等尚不能保证的条件仍明确提示需人工安排，不假装已经满足。 |
| 重试、离线和轮询体验 | 未保存补充时所有生成／重试／采用入口均要求先保存并完成理解。保存离线补充，避免迟到轮询覆盖编辑；不确定生成响应保留幂等标识，确认失败后才建立新重试。 |
| “还差一点”没有后续 | 负向反馈可明确加入改进要求，再理解、确认、生成；不自动发起额外生成。已有行程页面的新旅行入口先填写新的旅行想法。 |
| 降级看起来也像 AI 成功 | 草案明确携带模型或基础安排来源；模型不可用或资料不足时显示基础草案与原因，保留回答供重试。 |

## 已完成验证及证据边界

- 全量测试 **163／163**：shared 5、server 103、client 55；全工作区类型检查及 ESLint 通过。服务端和最终微信小程序构建通过。
- [真实 GPT-6 Luna 理解验收](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/gpt6-luna-interpret-validation.json)：200、6.98 秒。合成文字中的成都、1 天、美食、朋友、晚出发、避开成都博物馆正确进入当前 profile；所有模型引用逐字匹配，未猜日期。
- [真实 GPT-6 Luna 规划验收](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/gpt6-luna-validation.json)：200、9.31 秒。当前 parser 与 scheduler 接受响应，选中地点及逐地点理由进入草案。候选地点为明确夹具，这不是实际地图或完整线上链路验收。两条路径各请求一次，没有自动付费重放。
- [隔离 PostgreSQL 业务回归](./tmp/ai-experience-20261011-postgresql-validation.json)：真实 Prisma／PlanningService／Worker／候选服务／调度器通过 9 组断言。连续生成 5 份、同草案理解 8 次；6 个并发重复请求和完成后重放仅 1 个任务／1 次模型夹具调用；改偏好、排除地点、失败／降级／取消额度、标准模式 3 次及读取不调用提供商均通过。外部服务为夹具，临时数据库已关闭。
- [客户端验证](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/client-validation.json)：22 项聚焦事件回归、类型检查、构建通过。主包 947,167 字节，总包 993,516 字节；160 个构建模块无缺失依赖。
- [候选包核验](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/artifact-validation.json)：216 个源码文件逐项哈希与白名单一致，ZIP 完整，客户端匹配最新构建证据，服务端匹配最终 PostgreSQL 验证构建。

**尚未验证**：更新后的微信模拟器像素布局、实体手机、真实地图／天气与新部署共同工作的完整流程。当前未启用 DevTools 自动化设置，也未修改系统设置。

## 已准备的候选交付

- [发布清单与 SHA-256](<LOCAL_LEGACY_REPO>/artifacts/ai-experience-20261011/manifest.json)
- [后端及客户端源码包](<LOCAL_LEGACY_REPO>/artifacts/ai-experience-20261011/huaixu-ai-experience-source.tar.gz)
- [2.0.2 微信构建包，尚未上传](<LOCAL_LEGACY_REPO>/artifacts/ai-experience-20261011/huaixu-2.0.2-weapp-not-uploaded.zip)
- [测试阶段非秘密配置](<LOCAL_LEGACY_REPO>/deploy/.env.planning-testing.example)
- [本次部署与 V2 回退控制器，尚未执行](<LOCAL_LEGACY_REPO>/ops/release/remote-ai-experience.py)

源码包 SHA-256：`56ec46299590f9c2516febaa144b2158e8fc0873ad5e13e26ae59cc0a30e099f`。

微信构建包 SHA-256：`aab393dd2847237bfcab45f35af1862941ed8bf5b7261073ae9f5ab0ec16bb25`。

## 使体验版生效的下一步

拟将源码部署到 `/opt/huaixu/releases/v2-20261011-ai`：复用既有数据库和受保护凭据路径，备份、构建并验证后，只替换本项目 API 与规划 worker，刷新既有 Nginx 上游地址。启用 `CPA_MODEL=gpt-6-luna`、`PLANNING_QUOTA_MODE=testing`、`PLANNING_PROVIDER_DAILY_LIMIT=0`；之后上传微信 2.0.2 并更新体验版。

这会取消测试阶段每日生成与服务调用总量上限；仍保留每用户 2 个、全局 20 个活动任务上限，以及单任务超时、输入／输出限额和一次上游尝试。应在本次发布后复验实际手机。

回退恢复 **当前 V2 后端** `huaixu-api:v2-20260923-0130`、其 API／worker 配置和 current 指针。微信上传不等于体验版切换；覆盖体验版本前需核实平台是否保留可切回的旧版本，不将旧 2.0.0 包冒充 2.0.1 回退包。本次不新增数据库迁移，不修改 DNS，不涉及其他项目服务或微信正式审核发布。历史 `remote-v2.py rollback` 会回到更早 V1，不能用于本次回退。

控制器在上传后校验候选包 SHA-256、固定 Compose 项目及数据卷、旧镜像与配置、Prisma schema／全部迁移文件一致；如 schema 有差异即停止。按 `prepare → build → backup → cutover → activate` 执行；切换响应不确定时先 `verify` 复核，失败时按需 `rollback` 恢复旧 V2。[Python 编译及 8 组静态／模拟检查](<LOCAL_WORK_DIR>/小程序/validation/ai-experience-20261011/deployment-controller-validation.json) 通过，未在服务器执行，也未把静态检查描述为部署成功。

上线前仍需确认覆盖这次后端替换及体验版上传的授权，依据用户提供的全局 AGENTS.md「DNS、账号、付款、提交、发布、对外发送、生产数据变更和系统设置变更，应在执行前说明具体动作、影响和回退方式，取得覆盖该动作的确认」。

标准模式仍有已有维护边界：删除草案会级联删除历史任务，其额度与提供商计数不是独立账本；正式严格计费需另行实现持久账本。本次测试模式不宣称已经解决这一长期计费边界。
