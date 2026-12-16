# Cloudflare 静态站 + 公网 IPv4 房间服务

适用于没有自有域名的 D3 部署。网页不预设服务器，第一次由房主选择；邀请自动带上该服务地址，朋友确认后加入。`WEB_ORIGINS` 可使用实际的 `workers.dev` 或 `pages.dev` 正式站点来源。

## 已部署 D2：升级到 v0.3.0

先结束观影。D3 需要配套网页与服务端；服务重建会清空内存房间，升级后重新建房发邀请。保留原目录和 `.env`，不要删除 Caddy 数据卷。

1. 将 `releases/v0.3.0/syncreel-server-ip.tar.gz` 上传到服务器 `/opt/`，保留本地 v0.2.0 归档用于回退。
2. 在原服务器执行下列命令。压缩包只含环境变量示例，不含 `.env`。这次反代配置未变，仅重建房间服务。

```sh
cd /opt/syncreel-ip
tar -xzf /opt/syncreel-server-ip.tar.gz
cd deploy
docker compose -f compose.ip.yaml config --quiet
docker compose -f compose.ip.yaml up -d --build --wait --no-deps server
docker compose -f compose.ip.yaml ps
```

3. 用浏览器打开 `https://实际公网IPv4/rooms/api/info`，确认 `capacity` 为 `5` 且 `features` 包含 `members`。向原 Cloudflare 项目发布 `releases/v0.3.0/syncreel-pages.zip`，保留原站点地址，所有成员刷新页面。更换站点来源才需要更新 `WEB_ORIGINS`（不能以 `/` 结尾）。
4. 验收：三端进入，改昵称，轮流调速、暂停和定位；开启仅房主控制，确认成员控件禁用。加入到五人，再用第六个独立窗口验证房满。手机锁屏再返回、Wi-Fi 切蜂窝网络后确认进度和席位；房主退房确认只有一人接任。最后验证更新邀请、移除和解散。回退时用 v0.2.0 同名两份归档重复上述部署。

## 先发网页

在 Cloudflare 控制台打开 Workers & Pages → 创建应用 → Pages → 拖放文件，上传 `syncreel-pages.zip`。压缩包顶层应为 `index.html` 和 `assets/`，无须配置构建命令。记下正式的 `https://项目名.pages.dev` 地址，先用「单人播放」验证网页和视频。每次预览生成的临时域名不是正式地址。

## 再启动房间服务

服务器需有可从互联网访问的稳定公网 IPv4，TCP 80、443 空闲且放行。80 用于 Let’s Encrypt 的 HTTP-01 验证和续期，443 用于 HTTPS 和 WSS。无需暴露 8787。确保服务器能访问镜像仓库、npm 和证书服务。已有同域部署占用端口时不要同时启动两套代理。

将 `syncreel-server-ip.tar.gz` 上传至服务器 `/opt/`。首次部署在服务器上以 root 执行：

```sh
mkdir -p /opt/syncreel-ip
tar -xzf /opt/syncreel-server-ip.tar.gz -C /opt/syncreel-ip
cd /opt/syncreel-ip/deploy
cp -n .env.ip.example .env
nano .env
```

替换两个示例值。`PUBLIC_IP` 只写公网 IPv4，`WEB_ORIGINS` 用完整的网页来源，不含路径或结尾斜杠。

```dotenv
PUBLIC_IP=192.0.2.10
WEB_ORIGINS=https://your-project.pages.dev
```

```sh
docker compose -f compose.ip.yaml config --quiet
docker compose -f compose.ip.yaml up -d --build --wait
docker compose -f compose.ip.yaml ps
docker compose -f compose.ip.yaml logs --tail=50 proxy
```

在浏览器访问 `https://实际公网IPv4/rooms/healthz`，证书受信任且返回 `ok` 后，打开静态网页，点「选择服务器」，输入 `https://实际公网IPv4/rooms/`，测试连接，保存并建房。根路径 `/` 预期返回 404，服务器只转发 `/rooms/` 下的同步服务。服务器重启会清空内存房间。

如果失败，先检查公网 TCP 80 是否能到达这台 Caddy、443 是否被占用、IP 是否与配置一致。容器健康不代表公网证书已签发。不要忽略浏览器证书错误。证书有效期约 6 天，Caddy 自动续期，保持端口 80 可用并保留数据卷。健康检查通过而连接测试失败时，核对 `WEB_ORIGINS` 是否与浏览器实际来源一致。修改 `.env` 后在该目录运行 `docker compose -f compose.ip.yaml up -d --wait`。

## 从项目源码重新打包（Mac）

在项目根目录执行，按根目录 `package.json` 的版本号输出到 `releases/v<版本号>/`。同一版本重新打包会更新该目录中的两个同名文件。后端构建只读取网页工作区的包清单来解析统一锁文件，不包含网页源码或静态资源。

```sh
release_dir="$PWD/releases/v$(node -p 'require("./package.json").version')"
mkdir -p "$release_dir"
VITE_DEFAULT_SERVER= npm run build -w syncreel-web
(cd syncreel-web/dist && zip -X -FS -r "$release_dir/syncreel-pages.zip" index.html assets)
COPYFILE_DISABLE=1 tar -czf "$release_dir/syncreel-server-ip.tar.gz" \
  .dockerignore package.json package-lock.json \
  deploy/.env.ip.example deploy/compose.ip.yaml deploy/Caddyfile.ip deploy/Dockerfile deploy/IP.md \
  syncreel-web/package.json syncreel-server/package.json syncreel-server/src \
  syncreel-shared/package.json syncreel-shared/src
```
