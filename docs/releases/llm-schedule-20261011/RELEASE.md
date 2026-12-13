# v2-20261011-llm-schedule

已于 2026-10-12 部署激活，客户端继续使用已上传的 2.0.2。

旧链路要求 LLM 仅选地点，本地 scheduler 决定时间，导致夜间酒馆诉求仍得到下午安排。现在 LLM 返回完整 items，直接决定顺序、起止时间、活动类型和理由；执行层仅验证一致性、映射真实地点与固定安排。没有本地默认夜间时刻、19 点截止、餐休补排或压缩重排。无地点自由条目缺标题时从模型理由首句提取展示标题，不改变时间或完整理由。酒馆关键词只用于事实检索。已删除完整日程后不参与结果的路线查询。

本地 195 项测试、全工作区 typecheck/lint、server build 通过。真实模型及 HTTP/worker 验证中，晚点酒馆为 20:00–22:00，追加 21 点以后为 21:15–23:00；采用后 7 项活动的时间、顺序、理由与草案一致。QA 曾将特色中餐馆「养鱼小酒馆」误判为夜生活，完整诊断已区分；原失败证据保留。

当前镜像 `huaixu-api:v2-20261011-llm-schedule`，ID `sha256:95481ee938ae5f7c125180035409945a8d3f9dfcab9ed34a152bcdd80af04b98`。API/worker healthy，模型 `gpt-6-luna`，testing 与并发配置不变。数据库、schema/migrations、edge 与客户端运行时代码不变；备份、公网 HTTPS 与部署编译文件身份检查通过。源包 SHA256 `4eb5c971ef4fe25e7df08d1bc6dbc8561d08f432a514f4d0d2045d7e07fcb90e`，217 文件，仅 5 个后端运行时文件改变。

完整记录：[本次修复与证据](<LOCAL_WORK_DIR>/小程序/槐序行澜_AI日程接管_20261012.md)。证据目录 `<LOCAL_WORK_DIR>\小程序\validation\llm-schedule-20261011\`。

回退目标为 `v2-20261011-ai`。需先独立复核旧 Compose 与 `controller-state.json` 的 `composeSourceSha256`，再通过新控制器 rollback；不能使用历史 V1 回退工具。本次未进行实体手机 UI 验证、重新上传或正式审核发布。
