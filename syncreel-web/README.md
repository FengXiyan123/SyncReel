# SyncReel 网页 · v0.6.2

2～5 人使用共享队列观看原生视频、HLS、DASH 或允许嵌入的 YouTube 内容。房主选片，成员可添加待播视频。共同播放能力由服务器取交集。单人播放不创建网络房间。

## 本机运行

从 `syncreel-web/` 返回项目根目录，按统一锁文件安装：

```sh
cd ..
npm ci
npm run server
```

另一个终端从根目录运行 `npm run dev`，打开 localhost:5173，点「使用示例视频」→「创建房间」→「复制邀请链接」。在另一个浏览器窗口打开邀请，确认服务器后加入。若浏览器拦截自动播放，点「进入观影」。首页示例是 W3C 托管的约 33 秒 Big Buck Bunny 预告片，适合快速体验。

服务器选择和命名保存在本机。共享视频地址不允许有账号、查询参数或片段。单人模式仍支持带查询参数的 HTTPS 直链。

非房主可用「更换本机片源」选择同版影片的其他 HTTPS 链接。链接只传给本机播放器，保留原来的 `mediaId` 参与同步。可随时切回房间片源，切集或刷新自动清除本机选择。

- 房间面板显示昵称、房主、加载、就绪、缓冲、播放受阻及离线状态。房主可开启「仅房主控制」、转交、移除、更新邀请或解散。移除成员会同时更新邀请，旧链接失效。
- 聊天室支持普通文字和跟随队列条目、影片进度的弹幕。房主可禁言，本机可屏蔽或调整显示。嵌入播放器和画中画请在网页查看[聊天记录和限制](../README.md#聊天与弹幕)。
- 默认自由跟随。「严格等待」时有已加载成员持续缓冲约 1.5 秒，全房暂时停住。30 秒后房主可再等或跳过本次缓冲。等待中手动暂停，缓冲结束也不会恢复播放。
- 断线后暂停本机并自动重试。服务发现断线后保留席位 60 秒；房主超时或主动返回首页，最早仍在线的成员接任。若想指定接任者，可先转交再离开。空房保留 30 分钟，仍持有效邀请的人可以重新进入。彻底结束请用「解散房间」。

## 检查与部署

| 命令 | 用途 |
| --- | --- |
| `npm run lint` | 检查代码规范 |
| `npm test` | Vitest：时间轴、协议、权限、断连与时序 |
| `npm run build` | 类型检查并生成 `dist/` |
| `npm run check` | 依次执行 lint、单测和构建 |
| `npm run preview -w syncreel-web` | 本机预览已构建的静态站点 |
| `npm run test:e2e` | 使用本机 Google Chrome 和已有的 `dist/` 运行 Playwright |

先执行 `npm run check`，再运行浏览器测试。测试使用临时浏览器上下文、真实房间服务和 FFmpeg 生成的 8 分钟 H.264/AAC 片源。可选长测：

```sh
# 真实等待 30 秒后加入，02:00 恢复，播放 5 分钟后刷新
LONG_RUN=1 npm run test:e2e -- -g 双人

```

跨设备时将 `dist/` 的内容放到双方可访问的 HTTPS 静态站点。根目录和带末尾斜杠的子目录（如 `/cinema/`）均可，保持 `assets/` 相对路径。邀请参数位于 `#` 后，无需路由回退。localhost 邀请仅适合同一台机器。

真机验收选一条双方都能播放、支持 HTTP Range、超过 7 分钟的 HTTPS MP4。先分别单人跳转到后半段，再让 A 播到 00:30，B 加入、暂停、拖到 02:00，A 恢复播放 5 分钟，B 刷新确认进度。分别在同一 Wi-Fi、家庭宽带与移动网络测试。记录网络类型、连接成功次数、浏览器和播放异常，不记录邀请或片源参数。

## 代码边界

- `src/app`：首页、邀请入口、会话生命周期和换片表单。
- `src/player`：原生视频、触控与本地校准。只有用户控制提交操作，加载和缓冲事件不触发全房命令。
- `../syncreel-shared/src`：消息、邀请、连接、时间轴和服务器时钟估计。播放器每两秒检查漂移。小于 100 ms 忽略，超过 800 ms 跳转，其余用约 4% 的临时倍速校准。
- `../syncreel-server/src`：校验来源和角色，处理操作顺序、去重和广播。见[部署说明](../deploy/README.md)。

各端需能独立访问、解码相同时间轴的点播视频。暂不支持本地文件共享或离线组房。

## 直接依赖

版本与许可证来自本次 `package-lock.json`。测试工具不随网页部署。

| 用途 | 包与锁定版本 | 许可证 |
| --- | --- | --- |
| 服务端连接池与检查点 | mysql2 3.27.0 | MIT |
| 非原生 HLS 点播 | hls.js 1.7.5 | Apache-2.0 |
| DASH 点播和轨道选择 | dashjs 5.3.0 | BSD-3-Clause |
| 嵌入控制接口声明（仅编译） | @types/youtube 0.3.0 | MIT |
| 界面 | react / react-dom 19.3.1、@phosphor-icons/react 2.1.10 | MIT |
| 连接与协议 | 服务端 ws 8.21.3、@types/ws 8.18.1，共享 zod 4.6.7；浏览器用内置 WebSocket，替换 Trystero 直连以支持跨网 | MIT |
| 样式与构建 | tailwindcss / @tailwindcss/vite 4.3.5、vite 8.4.4、@vitejs/plugin-react 6.3.1 | MIT |
| 类型 | typescript 6.0.3 | Apache-2.0 |
| 类型声明 | @types/node 26.6.12、@types/react 19.3.4、@types/react-dom 19.3.0 | MIT |
| 规范 | eslint 10.17.0、@eslint/js 10.0.1、typescript-eslint 8.76.0、globals 17.15.0、eslint-plugin-react-hooks 7.1.1、eslint-plugin-react-refresh 0.5.8 | MIT |
| 单测 | vitest 5.1.2 | MIT |
| 浏览器测试 | @playwright/test 1.66.0 | Apache-2.0 |
| 测试片生成 | @ffmpeg-installer/ffmpeg 1.1.0 | 安装器 LGPL-2.1，二进制按各平台构建许可 |
