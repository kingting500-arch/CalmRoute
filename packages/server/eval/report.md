# CalmRoute T8 实测报告

**未通过**　上海基准日 2026-12-14。线上证据完整且改善的主场景 1/12，要求至少 10。三语调整 0/3，粘贴导入再优化 0/3。

含降级结果在内，主场景中有 11/12 份行程经本地复算有改善。其中采用通过校验的主模型提议共 9 份。

腾讯地图 P5 步行探针未验证。原始时长 — 分钟，落库 — 分钟，v2 独立键与二次缓存命中未确认。
和风天气未配置，未验证线上天气风险。

## 验收指标

完成 19/19 份本地复算。以下计数只覆盖已得到的结果，降级输出和缺失的线上调用不能证明真实链路零违规。

| 检查 | 观察值 | 要求 |
| --- | ---: | ---: |
| 新增阻塞 | 0 | 0 |
| 锁定节点变化 | 0 | 0 |
| 无依据地点 | 0 | 0 |
| 平静行程误改 | 0 | 0 |
| 数字偏差超限 | 0 | 0 |
| 丢失节点 | 0 | 0 |

## 前后对比

主集仅计 G01–G12。每次均用该次优化采集的同一份事实复算。提分或阻塞减少，并且分数、通勤、折返和节点完整性均未退步，才计为改善。新增阻塞按日期、类别和节点匹配。分钟容差为 ±1，其余证明数值要求相符。

| 编号与场景 | 舒适度 | 阻塞 | 通勤（分） | 实测有向边 | 天气 | 最终方案 | 调用或降级 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| G01 杭州 · 灵隐与岳庙撞时 | 60 → 100 | 1 → 0 | 7 → 7 | 0/2 | unavailable | llm_verified | MAP_INCOMPLETE |
| G02 成都 · 熊猫基地夹在市中心两站之间 | 16 → 100 | 0 → 0 | 48 → 26 | 0/6 | unavailable | solver | MODEL_PROPOSAL_REJECTED / MAP_INCOMPLETE |
| G03 北京 · 离开天坛时高铁已经发车 | 50 → 100 | 1 → 0 | 7 → 7 | 0/2 | unavailable | llm_verified | MAP_INCOMPLETE |
| G04 上海 · 豫园到浦东机场只留五分钟 | 50 → 100 | 1 → 0 | 63 → 63 | 0/2 | unavailable | llm_verified | MAP_INCOMPLETE |
| G05 西安 · 到站后没有留足进站时间 | 80 → 100 | 1 → 0 | 6 → 6 | 0/2 | unavailable | llm_verified | MAP_INCOMPLETE |
| G06 苏州 · 周一闭馆，保留园林游览 | 51 → 100 | 1 → 0 | 2 → 1 | 0/6 | unavailable | solver | MODEL_PROPOSAL_REJECTED / MAP_INCOMPLETE |
| G07 南京 · 首日近九小时，次日仅一站 | 30 → 83 | 2 → 0 | 28 → 23 | 0/6 | unavailable | llm_verified | MAP_INCOMPLETE |
| G08 重庆 · 混合交通赶不上酒店入住 | 60 → 100 | 1 → 0 | 65 → 65 | 估算 | unavailable | llm_verified | 已核验 |
| G09 广州 · 露天登山与公园行程 | 60 → 100 | 1 → 0 | 9 → 9 | 0/2 | unavailable | llm_verified | MAP_INCOMPLETE |
| G10 广州 · 广州到佛山再折回广州 | 30 → 100 | 0 → 0 | 68 → 37 | 0/6 | unavailable | llm_verified | MAP_INCOMPLETE |
| G11 武汉 · 两天都挤掉转场时间 / relaxed | 66 → 100 | 1 → 0 | 24 → 24 | 0/4 | unavailable | llm_verified | MAP_INCOMPLETE |
| G11B 武汉 · 两天都挤掉转场时间 / balanced | 66 → 100 | 1 → 0 | 24 → 24 | 0/4 | unavailable | llm_verified | MAP_INCOMPLETE |
| G12 上海 · 静安寺、预约午餐与外滩慢游 | 100 → 100 | 0 → 0 | 11 → 11 | 0/6 | unavailable | no_significant_change | MODEL_PROPOSAL_REJECTED / MAP_INCOMPLETE |
| zh-CN 调整 · 轻松一点 | 100 → 100 | 0 → 0 | 11 → 8 | 0/6 | unavailable | llm_verified | MAP_INCOMPLETE |
| zh-TW 调整 · 下午輕鬆點 | 100 → 100 | 0 → 0 | 11 → 8 | 0/6 | unavailable | llm_verified | MAP_INCOMPLETE |
| en 调整 · Leave an hour later. | 100 → 100 | 0 → 0 | 11 → 11 | 0/6 | unavailable | llm_verified | MAP_INCOMPLETE |
| P01 杭州 · 粘贴再优化 | 60 → 100 | 1 → 0 | 0 → 0 | 0/6 | not_requested | llm_verified | IMPORT_UNVERIFIED / MAP_INCOMPLETE |
| P02 成都 · 粘贴再优化 | 45 → 100 | 1 → 0 | 0 → 0 | 0/6 | not_requested | llm_verified | IMPORT_UNVERIFIED / MAP_INCOMPLETE |
| P03 上海 · 粘贴再优化 | 72 → 100 | 1 → 0 | 0 → 0 | 0/2 | not_requested | llm_verified | IMPORT_UNVERIFIED / MAP_INCOMPLETE |

## 原行程风险与导入核验

- G01　time_overlap
- G02　no_break、backtracking、insufficient_commute
- G03　missed_deadline
- G04　missed_deadline
- G05　missing_buffer
- G06　attraction_closed、backtracking
- G07　time_overlap、day_overload、no_break、backtracking
- G08　time_overlap
- G09　time_overlap
- G10　backtracking、insufficient_commute
- G11　time_overlap、insufficient_commute，按日转场空档 35 / 29 分钟
- G11B　time_overlap、insufficient_commute，按日转场空档 25 / 19 分钟
- G12　无风险

- P01　ai，逐字引用 3/3，地图定位 0/3，地点顺序与原文时段匹配，无依据地点 0
- P02　ai，逐字引用 3/3，地图定位 0/3，地点顺序与原文时段匹配，无依据地点 0
- P03　ai，逐字引用 3/3，地图定位 0/3，地点顺序与原文时段匹配，无依据地点 0

混合交通使用估算，实测边不含估算。缺少实测路线时，通勤列可能是距离估算或缺失坐标后的零值。周一闭馆取自样例约束。只有真实预报为不利天气时才要求出现 weather_exposure。三语调整分别使用平静原稿，不计作未请求的改动。

AI_UNVERIFIED 表示缺少成功的 Responses 调用或完整用量。MAP_INCOMPLETE 表示实测路线不足。模型提议未通过核验时保留求解器结果并标记 MODEL_PROPOSAL_REJECTED。规则调整、规则导入及确证不足的结果均不计入对应的线上成功数。

## AiCall 记录

独立临时 PostgreSQL 中成功完成 /v1/responses 的调用 22/22，计划 22 次。输入 / 输出 token 合计 11694 / 5399。熔断等本地拒绝不产生 AiCall。

| 编号 | 任务 | 模型 | 路由 | 输入 | 输出 | 毫秒 | 状态 |
| --- | --- | --- | --- | ---: | ---: | ---: | --- |
| G01 | optimize | gpt-6-luna | responses | 462 | 192 | 5697 | success |
| G02 | optimize | gpt-6-luna | responses | 680 | 431 | 11617 | success |
| G03 | optimize | gpt-6-luna | responses | 470 | 220 | 6460 | success |
| G04 | optimize | gpt-6-luna | responses | 471 | 235 | 6361 | success |
| G05 | optimize | gpt-6-luna | responses | 471 | 181 | 6313 | success |
| G06 | optimize | gpt-6-luna | responses | 553 | 233 | 6865 | success |
| G07 | optimize | gpt-6-luna | responses | 768 | 462 | 10784 | success |
| G08 | optimize | gpt-6-luna | responses | 470 | 207 | 6130 | success |
| G09 | optimize | gpt-6-luna | responses | 464 | 189 | 5531 | success |
| G10 | optimize | gpt-6-luna | responses | 647 | 554 | 12734 | success |
| G11 | optimize | gpt-6-luna | responses | 671 | 282 | 6431 | success |
| G11B | optimize | gpt-6-luna | responses | 670 | 285 | 7438 | success |
| G12 | optimize | gpt-6-luna | responses | 452 | 12 | 1895 | success |
| zh-CN | adjustment | gpt-5.6-luna | responses | 624 | 100 | 4300 | success |
| zh-TW | adjustment | gpt-5.6-luna | responses | 627 | 102 | 3321 | success |
| en | adjustment | gpt-5.6-luna | responses | 613 | 109 | 3581 | success |
| P01 | import | gpt-5.6-luna | responses | 284 | 181 | 5505 | success |
| P01 | optimize | gpt-6-luna | responses | 575 | 263 | 6660 | success |
| P02 | import | gpt-5.6-luna | responses | 296 | 151 | 4836 | success |
| P02 | optimize | gpt-6-luna | responses | 609 | 337 | 7304 | success |
| P03 | import | gpt-5.6-luna | responses | 289 | 169 | 5427 | success |
| P03 | optimize | gpt-6-luna | responses | 528 | 504 | 10584 | success |

复跑命令为 `pnpm --filter @huaixu/server run eval:live`。每次使用新库，结束后清理。未通过时返回非零退出码。
