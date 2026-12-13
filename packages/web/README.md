# CalmRoute Web

在仓库根目录执行 `pnpm install`、`pnpm build:shared`，再启动 `pnpm dev:web`。开发和预览均将 `/api` 转发到本机 3000 端口并保留 Host。API 可单独用 `pnpm dev:server` 启动。首页的三套录制预览无需后端支持。

`pnpm build:web` 生成 `packages/web/dist`，`pnpm preview:web` 预览产物。执行 `pnpm qa:web` 会启动短时预览服务，先检查安装提示、录制示例和离线深链，再运行 `e2e/smoke.mjs`。后者使用构建后的 PWA、同源模拟 API 和测试用 `/u.js`，覆盖 1440×900 与 390×844 下的简中、繁中、英文完整旅程。截图写到仓库的 `artifacts/batch-b-screenshots/`。Windows 默认使用本机 Chrome，其他平台默认使用 Playwright 的 Chromium，可以通过 `PLAYWRIGHT_CHANNEL` 选择现有浏览器。

## 同源入口

线上根目录应由 HTTPS 提供。仅开发和预览中间件在本地返回空统计脚本，正式 HTML 直接引用 `/u.js`。脚本由宿主提供，不能让 SPA 回退把 HTML 返回给脚本请求。若主机提供真实脚本文件，可在 Caddy 站点内使用以下路由。将 `CALMROUTE_ANALYTICS_ROOT` 指向包含真实 `u.js` 的目录。若已有统计服务的同源代理，保留其专用处理器即可。

```caddyfile
handle /u.js {
    root * {$CALMROUTE_ANALYTICS_ROOT}
    file_server
}
handle /api/* {
    reverse_proxy 127.0.0.1:3000 {
        flush_interval -1
    }
}
handle {
    root * {$CALMROUTE_WEB_ROOT}
    try_files {path} /index.html
    file_server
}
```

发布前应在真实域名检查根路径与脚本均返回 200，核对脚本 MIME、实际执行和活动后台记录。页面不能证明公网统计已经生效。本地测验不会发送访客数据。

## 示例与离线

- 在 T4 的样例、求解器或规则变化时，执行 `pnpm build:server`、`node packages/web/scripts/record-demos.mjs` 和 `pnpm --filter @huaixu/web test`。录制脚本逐语言调用固定样例的求解器，测试会回放操作并用共享验证器重算 Proof。
- Service Worker 预缓存应用外壳，用 NetworkFirst 读取公开示例。行程、优化和分享详情由 `src/lib/travel.ts` 先走网络，读取超时 3 秒或服务不可用时才回退至 IndexedDB。私有快照按访客隔离。浏览器在离线时使用上次访客标识，清除站点数据会移除本机副本。
- 分享失效后，下一次在线读取会删除对应副本。离线无法获知远端刚发生的撤销。公开页仅按站点顺序画示意图，不包含精确坐标。
- 在途模式将完成、跳过和 30 分钟顺延保存在独立的 Dexie 快照。在线时立即同步，离线时等在途页恢复连接或再次打开后按版本顺序重放。版本冲突时保留本机副本。离线录制示例仅在本机修改。
- 舒适度总分由共享的 Comfort v2 引擎计算。六条诊断条显示各组检查的通过比例，标签为设计参考权重。没有适用检查时显示「—」。示例通勤使用录制矩阵，其他行程可主动核对路况与天气，缺失路网数据时会标明估算。
