# 单台 Linux 主机部署 D3

没有自有域名、网页托管在 Cloudflare Pages 时，请用[公网 IP 仅部署后端](IP.md)。下文适用于已有域名的部署。

在有 Docker Engine 和 Compose v2（支持 `start_interval`）的 Linux 主机上准备完整项目目录。将域名 A/AAAA 指向实际可达的服务器，开放 TCP 80 和 443。若没有 IPv6 连通性，不要发布无效的 AAAA 记录。无需开放 8787 或数据库端口。

在项目根目录复制配置：

```sh
cp deploy/.env.example deploy/.env
```

把 `deploy/.env` 中的示例域名替换为自己的域名：

```dotenv
DOMAIN=watch.example.com
WEB_ORIGINS=https://watch.example.com
BASE_PATH=/rooms/
VITE_DEFAULT_SERVER=/rooms/
```

`DOMAIN` 不含协议。`WEB_ORIGINS` 填网页来源（协议、主机、非默认端口，不含路径或结尾斜杠），多个用英文逗号分隔。`BASE_PATH` 是服务端和 Caddy 共同使用的前缀，用 `/` 开头和结尾；同域托管不要占用网站根路径。`VITE_DEFAULT_SERVER` 是构建参数，改后重新构建网页。

```sh
cd deploy
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
```

浏览器打开 `https://watch.example.com/rooms/healthz` 应显示 `ok`，`/rooms/api/info` 应返回 SyncReel v2 信息。再打开 `https://watch.example.com/`，检查浏览器证书有效，点服务器名称 → 测试连接。网络面板中 `/rooms/ws` 应为 101 升级。Caddy 自动管理 HTTPS，同一前缀原样反代到内网服务。容器的健康检查只检查内部 HTTP。

**独立静态站**：把实际网页来源也加入 `WEB_ORIGINS`，重新执行 `docker compose up -d --wait`。在项目根目录运行下列命令，部署 `syncreel-web/dist/` 的内容到静态主机。子目录 URL 应以 `/` 结尾；注意允许 `connect-src https: wss:`、`media-src https:`。如无默认服务器，将构建变量赋空字符串。

```sh
VITE_DEFAULT_SERVER=https://watch.example.com/rooms/ npm run build
```

**故障定位**：

- 健康检查失败：先看 `docker compose ps` 和 `docker compose logs --tail=50 server`，核对 `BASE_PATH`、DNS、80/443、防火墙和证书。不要把邀请链接贴入日志。
- API 通但连接失败：核对 `WEB_ORIGINS`，反代保留 `Origin`、路径和 WebSocket 升级头；避免重定向，外层代理的空闲超时应大于 35 秒。网页每 5 秒发心跳，超过 25 秒未收到回应提示断开，服务端在约 35～40 秒无消息后清理连接。
- 服务重启：启动期间反代可能暂时返回 502；等 `api/info` 返回 200 后再刷新。内存房间已失效，需重新建房。D3 网页和服务需配套升级。
- 邀请失效：移除成员、更新邀请或解散会使原邀请失效。房主主动退出或掉线保留 60 秒后超时，会自动转交给在线成员。每房五席，空房 30 分钟后清理。实例最多 100 间房、256 个连接；每连接每秒 40 帧、每帧最多 16 KiB。
- 已连接但无法播放：分别用单人模式验证两端的 HTTPS MP4、解码及拖动。服务不代理视频。自动播放被阻止时点「进入观影」。不要共享含访问凭据的地址。
- 备份与回退：D3 没有房间数据备份。保留整套源码、锁文件和 `deploy/.env`；安全备份 Caddy 的 `caddy_data`、`caddy_config` 卷，恢复时沿用 Compose 项目名。升级前记录当前版本；如需回退，在上一份完整项目中用相同配置和项目名重新构建并启动。`docker compose down` 停止服务并保留卷。重建房间服务后旧邀请失效。

**双真机验收**：准备双方可访问、超过 7 分钟且支持拖动的 HTTPS MP4，首页短片不够长。Mac 播至 00:30，Android 用新邀请加入，手机暂停并拖至 02:00，确认两端仍暂停。Mac 恢复播放 5 分钟，手机刷新后应跟上约 07:00 的当前进度。房主换片，确认两端都停在新片开头。先测同一 Wi-Fi，再在打开新邀请**之前**关闭手机 Wi-Fi，使用移动网络重复。按[路线图](../doc/ROADMAP.md)分别记录入房、首帧、跳转、重入和失败阶段。
