# SyncReel · v0.3.0

2～5 人通过同一台房间服务同步观看公开的 HTTPS MP4。每个播放器独立加载视频，服务端只处理控制消息。单人播放不需要房间服务。

| 目录 | 作用 |
| --- | --- |
| [syncreel-web](syncreel-web/README.md) | React 静态网页、播放器、Chrome 端到端测试 |
| [syncreel-server](syncreel-server/src/main.ts) | Node + `ws`，来源校验、内存房间、成员权限和时钟 |
| [syncreel-shared](syncreel-shared/src) | 两端共用的协议、时间轴和无 DOM 客户端 |
| [syncreel-extension](syncreel-extension/README.md) | 扩展接入约定，D7 开始实现 |
| [deploy](deploy/README.md) | Linux 单机 Docker Compose、Caddy 和验收说明 |
| `releases/` | 本地部署包按版本归档，例如 `releases/v0.3.0/`。不随源码提交，见[打包步骤](deploy/IP.md) |
| [doc](doc/ROADMAP.md) | 开发路线、[v2 协议](doc/PROTOCOL-v2.md)、旧 P2P 归档 |

从 **SyncReel 根目录**运行。整个项目使用一个 Git 仓库和 npm workspaces，安装、测试和构建共用根目录的 `package-lock.json`。需要 Node.js ≥ 24.12 和 npm 11。发布静态网页只需构建后的 `syncreel-web/dist/`。

```sh
npm ci
npm run server
```

另开一个终端，在同一根目录运行：

```sh
npm run dev
```

打开 `http://localhost:5173`，开发模式默认连接 `http://127.0.0.1:8787/`。点「使用示例视频 → 创建房间 → 复制邀请链接」，在另一浏览器或隐私窗口打开，核对地址后确认加入。localhost 仅适合本机测试。手机使用[公网部署步骤](deploy/README.md)。

```sh
npm run check
npm run test:e2e
LONG_RUN=1 npm run test:e2e -- -g 双人
```

第一条跑 ESLint、Vitest、TypeScript 和生产构建。后两条使用本机 Google Chrome、独立浏览器上下文、FFmpeg 生成的 8 分钟样片和真实服务。默认占用回环端口 4173、8788、8789。长测实际等待约 5 分半钟。测试网站和服务可用 `TEST_SITE`、`TEST_SERVER` 指定。

D3 支持 0.5～2 倍速、共同控制或仅房主控制、严格等待及断线恢复。房间保存在内存，服务重启失效。升级时需更新网页和后端，见[公网 IP 部署](deploy/IP.md)。MySQL 从 D4 开始接入。D1 原型保留在历史提交 `5d01731`。
