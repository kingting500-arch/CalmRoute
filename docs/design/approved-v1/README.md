# 槐序行澜 Approved UI v1

本目录保存用户于 2026-08-12 批准的第一版视觉基线。实现必须使用真实 Taro 组件、图标库和独立素材复刻，不得把整张效果图作为页面背景。

## 视觉方向

- 方向：智能管家建议优先
- 品牌：奶油底、陶土主色、鼠尾草与雾蓝辅助色
- 核心信息顺序：摘要 → 智能建议 → 时间线 → 清单与分享
- 交互基线：微信原生导航栏、44px 最小点击区、正文对比度至少 4.5:1

## 画板清单

| 文件 | 页面 / 状态 |
| --- | --- |
| `01-detail-first-screen.png` | 详情页首屏与智能管家主卡 |
| `02-home-populated.png` | 首页有数据 |
| `03-home-loading.png` | 首页加载 |
| `04-home-empty.png` | 首页空状态 |
| `05-home-search-empty.png` | 首页搜索无结果 |
| `06-home-error.png` | 首页请求失败 |
| `07-create-step-1.png` | 新建行程第一步 |
| `08-create-step-2.png` | 新建行程第二步 |
| `09-create-step-3.png` | 新建行程第三步 / 模板预览 |
| `10-create-validation.png` | 新建行程校验状态 |
| `11-detail-long.png` | 详情长页 |
| `12-detail-suggestion-expanded.png` | 建议展开 |
| `13-detail-apply-preview.png` | 一键调整预览 |
| `14-node-add.png` | 新增节点 |
| `15-node-edit.png` | 编辑节点 |
| `16-node-location-permission.png` | 地图授权失败 |
| `17-node-save-error.png` | 节点保存失败 |
| `18-share-valid.png` | 分享有效 |
| `19-share-expired.png` | 分享失效 |
| `20-quick-start-sheet.png` | 快速开始弹层 |
| `21-poster-preview.png` | 海报预览 |
| `22-poster-generating.png` | 海报生成中 |
| `23-poster-album-permission.png` | 相册权限失败 |

## 验收方式

在微信开发者工具内以 390 × 844 视口捕获相同数据和状态，将实现截图与本目录对应画板并排比较。所有 P0、P1、P2 视觉问题修复后，才可将设计 QA 标记为通过。
