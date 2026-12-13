# CalmRoute Web

在仓库根目录执行 `pnpm install`、`pnpm build:shared`，再启动 `pnpm dev:web`。开发和预览均将 `/api` 转发到本机 3000 端口并保留 Host。API 可单独用 `pnpm dev:server` 启动。首页的三套录制预览无需后端支持。

`pnpm build:web` 生成 `packages/web/dist`，`pnpm preview:web` 预览产物。执行 `pnpm qa:web` 会启动短时预览服务，先检查安装提示、录制示例和离线深链，再运行 `e2e/smoke.mjs`。后者使用构建后的 PWA 和同源模拟 API，覆盖 1440×900 与 390×844 下的简中、繁中、英文完整旅程。截图写到仓库的 `artifacts/batch-b-screenshots/`。Windows 默认使用本机 Chrome，其他平台默认使用 Playwright 的 Chromium，可以通过 `PLAYWRIGHT_CHANNEL` 选择现有浏览器。

## 线上入口和统计脚本

线上由 [Caddy](../../deploy/edge/Caddyfile) 提供 HTTPS、同源 API 和 SPA 回退。页面在 `</body>` 前加载 Merry Shipmas 的 `https://app.merryshipmas.com/u.js`，项目标识为 `calmroute`。Service Worker 不缓存该脚本。

`pnpm qa:web` 通过 Playwright 拦截该地址，用本地 JavaScript 响应检查脚本标签和执行次数，离线重载也不会访问统计服务。手动开发和预览时会加载官方脚本。发布时需在真实域名核对脚本响应、执行情况和活动后台记录。

## 示例与离线

- 在 T4 的样例、求解器或规则变化时，执行 `pnpm build:server`、`node packages/web/scripts/record-demos.mjs` 和 `pnpm --filter @huaixu/web test`。录制脚本逐语言调用固定样例的求解器，测试会回放操作并用共享验证器重算 Proof。
- Service Worker 预缓存应用外壳，用 NetworkFirst 读取公开示例。行程、优化和分享详情由 `src/lib/travel.ts` 先走网络，读取超时 3 秒或服务不可用时才回退至 IndexedDB。私有快照按访客隔离。浏览器在离线时使用上次访客标识，清除站点数据会移除本机副本。
- 分享失效后，下一次在线读取会删除对应副本。离线无法获知远端刚发生的撤销。公开页仅按站点顺序画示意图，不包含精确坐标。
- 在途模式将完成、跳过和 30 分钟顺延保存在独立的 Dexie 快照。在线时立即同步，离线时等在途页恢复连接或再次打开后按版本顺序重放。版本冲突时保留本机副本。离线录制示例仅在本机修改。
- 舒适度总分由共享的 Comfort v2 引擎计算。六条诊断条显示各组检查的通过比例，标签为设计参考权重。没有适用检查时显示「—」。示例通勤使用录制矩阵，其他行程可主动核对路况与天气，缺失路网数据时会标明估算。
