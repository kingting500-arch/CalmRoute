# 槐序行澜 V2 设计 QA

日期：2026-09-23。**已解除白屏并完成关键页面真实截图对照；全状态、真机和微信正式发布验收未完成。后端已上线、2.0.0 已上传，见 docs/releases/v2-20260923/RELEASE.md。** V1 报告位于 `docs/design/qa/v1-report-archived.md`，不沿用其 passed 结论。

## 真值与方法

- 真值：`docs/design/approved-v2/` 九张批准画板。
- 实现：真实 Taro 组件、原生导航、系统中文字体和独立素材。没有整屏图背景、假进度、虚构天气或示意二维码冒充功能。
- 微信开发者工具视口 390×844；状态栏 47、导航 44，应用内容 390×753。官方截图 585×1130，归一化到 390×753。
- 画板的应用区域裁剪后与实际截图合为一个输入，左批准稿、右实现；同时输出首屏 focus 图。原画板并非等比例物理截图，裁剪高度近似，不宣称逐像素一致。
- 同态对照采用明确标注的合成杭州示例数据，不作为地图／天气／线上事实。公开分享有意裁剪私有备注。

| 组合图（docs/design/qa/v2/） | 真值 / 裁剪 x,y,w,h | 实际截图 |
| --- | --- | --- |
| compare-home.png | 01-home-states.png / 23,110,398,783 | home-reference-state.png |
| compare-detail.png | 04-trip-states.png / 24,107,462,925 | trip-reference-state.png |
| compare-share.png | 07-share-states.png / 27,126,459,899 | share-reference-state.png |
| compare-expired.png | 07-share-states.png / 508,126,459,899 | share-expired.png |

参数见 `docs/design/qa/v2/comparison-normalization.json`；重建命令 `node ops/qa/compare-v2.mjs`。

## 已发现并修复

| 级别 | 问题 | 当前证据 |
| --- | --- | --- |
| P0 | 混合编译缓存白屏；公开分享误运行私有 hooks，空对象异常导致一直加载 | 仅清编译缓存；公开／私有组件分离。有效、旧入口、失效、失败重试四条通过 |
| P1 | 旧大卡片与轻时间线差异明显，字号偏小 | 紧凑时间线、语义按钮、缩略插画及提高字号；最新 detail/share 组合图已检查 |
| P2 | 首页草案换行／居中、行动层级重复 | 单主行动、草案明确左对齐；最新 home 组合图已检查 |
| P2 | 节点编辑残留棕／蓝旧配色 | 节点类型、保存与地图统一松绿；node-edit.png 已检查 |
| P2 | 海报生成后预览空白 | Canvas 导出后以真实导出图展示；poster-ready.png 已检查 |
| P2 | 失效插画比例与标题过小 | 调整裁剪、字号，保持明确返回；最新 expired 组合图已检查 |

## 表面检查

- 排版：关键页面层级清楚；平台字体字形与生成稿不同。未声称所有大字设置验证通过。
- 间距：关键正文不被固定操作遮挡，分享隐私说明可滚动。详情已直接显示完整安排，不重复“查看完整安排”，改为当前天调整。
- 色彩：奶油白／松绿／深色正文；错误不只依赖颜色。尚未对所有旧组件穷尽机器对比度审计。
- 素材：独立水彩主图和缩略图，不宣称景点实拍。非杭州行程不套杭州封面。
- 控件：主要行动语义按钮，88 rpx 起的触区；节点可编辑，长按原有复制／删除菜单。真机读屏未验证。
- 状态：问答、固定限制、准备生成、草案、分享失败／失效、详情、编辑、海报有真实截图；权限拒绝、调整弹层、全部空搜索等未全部逐项组合对照。

## 证据边界

报告位于 `docs/design/qa/v2/`：weapp-report.json、weapp-flow-report.json、weapp-private-report.json、http-report.json、local-postgresql-report.json。微信登录与外部服务在端到端夹具中明确模拟。真实本机 PostgreSQL／Nest HTTP 不能替代实际微信用户或生产验证。

- [x] 冷启动恢复正常，核心路径截图和关键页面组合对照。
- [x] 本轮观察到的阻断、布局、字号、旧配色和海报预览问题修复并复查。
- [x] 主／总包预算、生产构建和相关行为检查。
- [ ] 九张画板全部状态、长文本／小屏／大字、真机权限拒绝最终对照。
- [x] 真实外部规划闭环、新版后端发布、实际微信登录和线上已有分享渲染验证。
- [ ] 另一个微信接收者手机验证，以及微信审核与正式发布。

**关键页面对照完成，不扩大为全部状态或生产验收通过。**

final result: blocked (remaining full-state/device/release validation; no longer blocked by simulator white-screen)
