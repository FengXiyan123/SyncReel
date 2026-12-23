# SyncReel 部署指南

适用版本：**v0.7.0**。房间服务采用协议 v2，每房最多 5 人。两种部署均需 MySQL，升级已有实例请直接看[升级与回退](#升级与回退)。使用浏览器扩展还需[放行扩展来源](#桌面扩展)。

| 方式 | 网页在哪里 | 服务端入口 | 使用的文件 |
| --- | --- | --- | --- |
| [静态网页与公网 IP 后端](#静态网页与公网-ip-后端) | 独立 HTTPS 静态站 | 公网 IPv4，Caddy 管理 IP 证书 | [compose.ip.yaml](compose.ip.yaml)、[.env.ip.example](.env.ip.example) |
| [域名同机部署](#域名同机部署) | Caddy 托管网页 | 与网页共用域名 | [compose.yaml](compose.yaml)、[.env.example](.env.example) |

**两种方式选一种。** 可以使用完整源码，也可以在开发机[生成部署包](#生成部署包)后上传。仅上传 `syncreel-server/` 无法构建，Docker 还需要根目录锁文件和共享工作区。

## 部署前准备

- Linux 服务器已安装 Docker Engine、Buildx 和支持 `start_interval` 的 Compose 插件。用 `docker version`、`docker buildx version`、`docker compose version` 确认。构建时需能访问镜像仓库和 npm，签发证书时需能访问证书服务。
- 安全组和防火墙允许公网访问 TCP 80、443。用 `ss -lntp` 确认端口空闲。若已有 Nginx 等服务占用，先协调端口；两份默认配置不能同时绑定同一组端口。无需对外开放 8787。
- 示例中的 `192.0.2.10`、`app.example.com`、`watch.example.com` 均为文档占位值。仅在服务器上的 `deploy/.env` 填写实际配置。不要把 `.env`、密钥、证书卷、真实邀请链接或原始日志放进仓库和发布包。

**区分网页来源与服务器地址：**

| 字段 | 示例 | 规则 |
| --- | --- | --- |
| `WEB_ORIGINS` | `https://app.example.com` | 浏览器实际打开的网页来源。包含协议、主机和非默认端口；不含路径、查询参数或末尾 `/`。多个来源用英文逗号分隔。 |
| 网页「服务器地址」 | `https://192.0.2.10/rooms/` | 房间服务的 HTTPS 基址，保留端口和服务路径。网页会自动发现 WebSocket 地址。 |

例如网页位于 `https://app.example.com/cinema/` 时，`WEB_ORIGINS` 仍填 `https://app.example.com`。不要把临时预览地址当作生产来源。

## 数据库配置

下文每次编辑 `deploy/.env` 时，除网页参数外还要填写数据库配置。设文件权限 `chmod 600 .env`，选择一种方式：

- **同机 MySQL 8.4**：保留模板中的 `COMPOSE_PROFILES=local-db`，填写不同的 `MYSQL_PASSWORD` 和 `MYSQL_ROOT_PASSWORD`（可在私有终端分别运行 `openssl rand -hex 32` 生成）。旧版升级需补齐这三行。数据库名和应用用户默认均为 `syncreel`。首次启动初始化 `mysql_data` 卷；已有卷修改环境变量不会重置密码。仅容器内网访问，不开放 3306。建议从 2 GB 内存开始评估实际占用。
- **已有 MySQL**：删除 `COMPOSE_PROFILES` 和 `MYSQL_ROOT_PASSWORD`，设置 `MYSQL_HOST`、`MYSQL_PORT`、`MYSQL_DATABASE`、`MYSQL_USER`、`MYSQL_PASSWORD`。使用独立 utf8mb4 库及仅限此库的 CREATE、SELECT、INSERT、UPDATE、DELETE 权限。跨主机配置可信证书并启用 `MYSQL_TLS=true`，使用证书匹配的主机名。容器内的 localhost 不是宿主机。

每个库只运行一个房间服务。启动时自动执行版本化迁移；连接失败不会退回内存。房间、邀请摘要、队列、进度和消息以单行 InnoDB 事务更新，提交后才广播。发言、切片、暂停和定位立即保存，平时约每 15 秒保存检查点。队列最多 50 条，条目序列化总量上限 48 KiB。服务不保存影片、明文邀请或席位凭据。

`syncreel_rooms.checkpoint` 的 `history` 包含聊天、弹幕、发言时的昵称、成员标识、发送时间和系统通知。新成员可读近期记录，每房合计最多 100 条、最长 24 小时。解散或空房满 30 分钟时随房间删除。停机期间到期的数据在恢复运行后清理。备份也含发言内容，应限制访问并单独设置保留期限。禁言只作用于席位，重启后不保留；个人屏蔽只在当前网页生效。

## 静态网页与公网 IP 后端

需要独立的静态站和稳定、可从公网访问的 IPv4。请选择同一版本的 `syncreel-pages.zip` 与 `syncreel-server-ip.tar.gz`。

### 1. 发布静态网页

将 `syncreel-pages.zip` 上传至支持 ZIP 的静态托管服务，或解压后发布其中的 `index.html` 和 `assets/`。以 Cloudflare Pages 为例，可在 Workers & Pages 中选择 Pages 的直接上传方式。已有静态项目直接更新原项目，保留原站点地址。

打开正式网址，先用「单人播放」验证网页和片源。记下浏览器地址栏中的网页来源。若配置了内容安全策略，需要允许连接选定服务的 HTTPS、WSS 地址，并允许加载对应的 HTTPS 媒体。子目录部署时，网页地址应以 `/` 结尾。

两种部署均应完整发布 `assets/`，包括按需加载的 HLS、DASH 脚本。若配置 CSP，`media-src` 需允许片源和 `blob:`，`connect-src` 需允许清单、分片及字幕来源，`worker-src` 需允许 HLS 使用 `blob:`。启用 YouTube 时允许 `https://www.youtube.com` 的脚本和 iframe。按实际可信来源配置，不把房间服务当视频代理。

### 2. 配置 Linux 服务

将后端包上传至服务器 `/opt/`。以下命令需有目标目录写入权限和 Docker 操作权限。若使用完整源码，跳过解压，直接进入其 `deploy/` 目录。

```sh
mkdir -p /opt/syncreel-ip
tar -xzf /opt/syncreel-server-ip.tar.gz -C /opt/syncreel-ip
cd /opt/syncreel-ip/deploy
test -f .env || cp .env.ip.example .env
nano .env
```

```dotenv
PUBLIC_IP=192.0.2.10
WEB_ORIGINS=https://app.example.com
```

`PUBLIC_IP` 只填公网 IPv4，不带协议或端口。IP 模式固定使用 `/rooms/`。Caddy 使用 HTTP-01 申请并续期短期 IP 证书，需持续保留 80 端口的公网访问和证书数据卷。

### 3. 启动并连接

```sh
docker compose -f compose.ip.yaml config --quiet
docker compose -f compose.ip.yaml up -d --build --wait
docker compose -f compose.ip.yaml ps
```

完成[上线检查](#上线检查)后，在静态网页点击「选择服务器」，填 `https://192.0.2.10/rooms/`（替换为实际地址），点击「测试连接」和「使用此服务器」。随后创建房间，受邀者确认服务器即可加入。直接访问 IP 根路径 `/` 返回 404 是预期行为。

## 域名同机部署

将域名 A 记录指向服务器公网 IPv4。只有 IPv6 确实可达时才添加 AAAA 记录。使用完整源码，或将本版本同域部署包上传到 `/opt/` 后解压。若直接使用源码，从其 `deploy/` 目录开始配置。

```sh
mkdir -p /opt/syncreel
tar -xzf /opt/syncreel-d7.tar.gz -C /opt/syncreel
cd /opt/syncreel/deploy
test -f .env || cp .env.example .env
nano .env
```

```dotenv
DOMAIN=watch.example.com
WEB_ORIGINS=https://watch.example.com
BASE_PATH=/rooms/
VITE_DEFAULT_SERVER=/rooms/
```

`DOMAIN` 不含协议。`BASE_PATH` 是 Caddy 和后端共用的服务前缀，首尾必须有 `/`，不要占用网页根路径。`VITE_DEFAULT_SERVER` 是构建参数，默认指向同域服务前缀。修改后要重新构建网页。

```sh
docker compose -f compose.yaml config --quiet
docker compose -f compose.yaml up -d --build --wait
docker compose -f compose.yaml ps
```

打开 `https://watch.example.com/`，在默认服务器上测试连接。Caddy 托管网页并反向代理房间请求。若还要允许独立静态站访问，将其来源追加到 `WEB_ORIGINS`，重新运行 `docker compose -f compose.yaml up -d --wait`，网页中选择 `https://watch.example.com/rooms/`。

## 桌面扩展

两条部署路径使用同一个 `syncreel-extension.zip`。这是桌面端单独安装的包，**不要上传到静态站或服务器**。无需新增端口、数据库表或浏览器代理。

1. 将 ZIP 解压到准备长期保留的目录。桌面 Chrome 116+ 打开 `chrome://extensions`，Edge 打开 `edge://extensions`。开启开发者模式，选择「加载已解压的扩展程序」，选中直接包含 `manifest.json` 的目录。源码构建时选择 `syncreel-extension/dist/`。
2. 记录扩展面板首页显示的「扩展来源」。本项目使用清单中的公开标识固定扩展 ID。将实际来源追加到服务器 `deploy/.env` 的 `WEB_ORIGINS`，保留原网页来源，英文逗号分隔，无尾斜杠。不要用 `*`。如果自行换了清单标识或发行渠道，按实际值填写。

```dotenv
WEB_ORIGINS=https://app.example.com,chrome-extension://fgmmapdjghhfaklmkohogiacbidahfdh
```

3. 如果只修改允许来源，进入 `deploy/` 执行 `docker compose -f compose.ip.yaml up -d --no-deps --wait server`；域名同机改用 `compose.yaml`。这会重建服务容器并中断现有连接，请在观影结束后操作。更新代码时按下方升级流程加上构建步骤。
4. 在视频标签页点击工具栏图标，选择与网页相同的服务基址，点「测试连接」并授权。浏览器权限按主机授予，服务实际地址仍须带正确端口和路径。扩展建房后，填写可信的 SyncReel 网页首页可生成网页邀请链接；留空则生成可在任一端粘贴的邀请片段。

选定标签页依靠工具栏触发的临时授权。面板关闭不退房。换目标时在新标签页重新点图标，再确认播放器。主动撤销服务器权限会退出房间；后台恢复需要重新绑定播放器，完整重启浏览器后通过有效邀请重新加入。更新扩展时退出房间、替换解压目录、在扩展管理页重新加载并刷新目标视频页。

## 上线检查

容器健康检查覆盖内部 HTTP 和数据库连接。请从另一台设备通过实际 HTTPS 地址完成以下检查。示例使用默认 `/rooms/` 前缀。

| 检查 | 预期结果 |
| --- | --- |
| 访问 `/rooms/healthz` | 浏览器信任证书，返回 `ok` |
| 访问 `/rooms/api/info` | 返回 `service: SyncReel`、`capacity: 5`，`features` 包含 `members`、`rate`、`strict`、`queue`、`mediaControls`、`chat`、`danmaku` |
| 网页「测试连接」 | 显示连接成功；网络面板中 `/rooms/ws` 成功升级为 WebSocket |
| 新建房间并邀请第二台设备 | 双方能看到成员列表，同步播放、暂停和拖动 |

**跨网验收**：选择所有设备均可访问、支持拖动且超过 7 分钟的 HTTPS MP4，首页短片不够长。A 播到 00:30，B 加入并暂停，拖到 02:00 后双方仍暂停。A 恢复播放 5 分钟，B 刷新后应跟上约 07:00 的进度。房主换片后两端停在新片开头。分别在同一 Wi-Fi 和手机关闭 Wi-Fi 后打开新邀请的场景测试。

**多人验收**：三端改昵称、调速和同时定位，确认进度收敛；开启仅房主控制，验证普通成员控件禁用。严格等待时手动暂停，缓冲结束后应保持暂停。满五人时刷新不重复占座，第六人被拒。测试手机锁屏、切网恢复、房主退出交接、移除成员、旧邀请失效和解散。

**聊天与弹幕**：A 收起聊天室，B 在空房发送文字，A 应看到未读数。选片后暂停在 00:10 发弹幕，检查暂停、倍速、快进、回看和同链接不同条目。A 禁言 B 时两种发送均应受限，解禁后可继续。B 断网时 A 发言，B 恢复后应只看到一次。重启后用有效邀请核对近期消息和暂停进度。

**扩展验收**：用普通 HTML5 页面加载同一 MP4，依次测试网页建房 → 扩展加入、扩展建房 → 网页加入、两个独立浏览器配置用扩展互联。验证原生控件、面板、网页三处操作没有回声；关闭面板后仍跟随，刷新视频页后停止控制，换集需重新选片。手测拒绝与撤回授权、弹幕遮挡、浏览器重启和第二台服务器。

**队列与恢复**：建空房，成员添加两次相同视频，房主选片、排序并打开连播。验证自然结束只切一条，手动切换暂停。记下暂停进度，私下保留邀请，在测试环境重启 `server` 后通过有效邀请重新加入，核对队列、倍速和暂停位置。旧席位失效，第一位重新加入者成为房主。

**播放器验收**：在目标设备分别打开 MP4、WebM、HLS、DASH 点播样片，检查首帧、声音、前后拖动、暂停、倍速、切片和退出后分片请求是否停止。多人测试时确认音量、画中画、字幕、音轨和清晰度只影响本机。允许嵌入的 YouTube 视频另测登录、地区、广告、自动播放和同步限制。

**成员本机换源**：房主暂停在非零进度，开启「仅房主控制」。成员点「更换本机片源」，用同版视频的另一个 HTTPS 地址测试。成员应停在相同进度，房主片源和队列不变。恢复播放后检查同步，再测试「恢复房间片源」和房主换集。若提示时长不符，检查是否相差超过 0.5 秒；若无法定位，检查本机源的 Range 和片头索引。

## 升级与回退

**从 v0.6.2 升级**：沿用协议 v2 和原检查点，无数据库迁移。要启用扩展，先在原 `WEB_ORIGINS` 追加扩展来源。按下方对应模式更新后端和网页，另行安装扩展。新版服务会在成员列表标明客户端类型，网页增加防止重绑定的标记。旧 v0.6.2 仍可使用基础同步，但缺少这些提示。退回 v0.6.2 可沿用相同数据库结构；停用扩展时同时移除扩展来源并更新服务配置。

**从 v0.6.0 / v0.6.1 升级**：先备份，再更新后端和网页。沿用现有环境变量、数据卷和表结构，无需手动执行 SQL。旧检查点按空历史读取。新版网页要求后端声明 `chat`、`danmaku`；旧网页不会接收消息，升级后所有人刷新。服务重启会断开连接，需使用有效邀请重新加入。**旧后端无法解析新增的 `history` 字段**，回退须恢复升级前的数据库备份，升级后的新记录不会随之保留。

**从 v0.6 之前升级**：网页和房间服务必须配套更新。先结束观影，保留上一版部署包，私下备份 `.env` 和 Caddy 的 `caddy_data`、`caddy_config` 卷。沿用原部署目录和 Compose 项目名。v0.2/v0.3 的内存房间不能迁移，升级时按[数据库配置](#数据库配置)补齐 `.env` 后重新建房。

已使用 MySQL 时先停止 `server`，将备份放到部署目录之外。以下为同机示例（域名模式换用 `compose.yaml`）。外接数据库使用相应管理工具执行一致性备份与恢复。

```sh
umask 077
docker compose -f compose.ip.yaml stop server
docker compose -f compose.ip.yaml exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysqldump --single-transaction --no-tablespaces --skip-triggers --set-gtid-purged=OFF -u "$MYSQL_USER" "$MYSQL_DATABASE"' > ../rooms-backup.sql
```

确认备份成功并在隔离环境试恢复。回退时先停写，将备份导入新的空库（例如同机空卷初始化后运行 `docker compose -f compose.ip.yaml exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -u root "$MYSQL_DATABASE"' < ../rooms-backup.sql`），再启动匹配版本。过期房间仍会清理。不要用旧服务直接写新版本的库。

**公网 IP 模式**：把同版本后端包上传至 `/opt/`，在原部署目录执行：

```sh
cd /opt/syncreel-ip
tar -xzf /opt/syncreel-server-ip.tar.gz
cd deploy
nano .env
docker compose -f compose.ip.yaml config --quiet
docker compose -f compose.ip.yaml up -d --build --wait
docker compose -f compose.ip.yaml ps
```

确认服务发现返回新版能力后，将同版本网页 ZIP 发布到原静态站，刷新浏览器。若代理配置也已变化或代理未启动，使用首次部署的完整启动命令。

**域名模式**：在原部署目录更新整套源码或解压新版同域包，保留 `deploy/.env`。进入 `deploy/`，重新执行域名模式的配置检查、构建和启动命令。

**回退**：恢复上一个版本的配套源码或部署包和相应配置，沿用项目名重新构建。独立静态站也要恢复配套网页。不要执行 `down -v` 删除证书卷。回退后重新做[上线检查](#上线检查)。

## 故障排查

下列命令从服务器 `deploy/` 目录运行。域名模式把 `compose.ip.yaml` 替换为 `compose.yaml`。只在本机查看日志，分享前移除可识别的地址、身份和凭据。

```sh
docker compose -f compose.ip.yaml ps
docker compose -f compose.ip.yaml logs --tail=50 server
docker compose -f compose.ip.yaml logs --tail=50 proxy
```

| 现象 | 优先检查 |
| --- | --- |
| 找不到模板或 Compose 文件 | 确认已解压对应包，当前目录是其中的 `deploy/`。 |
| `address already in use` | 检查 80、443 是否已被其他代理占用，避免停掉仍承载其他站点的服务。 |
| 证书不受信任 | 检查公网地址、DNS、入站端口及代理签发日志。证书必须匹配访问地址，不要跳过校验。 |
| 直接打开接口成功，网页返回 403 | `WEB_ORIGINS` 必须与网页实际来源精确匹配。去掉路径和末尾斜杠后，执行对应的 `docker compose -f compose.ip.yaml up -d --wait`。 |
| API 正常，WebSocket 失败 | 核对 `/rooms/` 前缀、`Origin` 和代理升级头，避免重定向。外层代理空闲超时应大于 35 秒。 |
| 启动时返回 502 | 等服务健康后重试 `api/info`；持续失败时检查后端及反代日志。 |
| 邀请失效或房满 | 更新邀请、移除成员或解散会使旧邀请失效。掉线席位保留 60 秒，空房 30 分钟后清理。 |
| 数据保存失败或健康检查 503 | 检查数据库健康、卷空间、权限与连接参数，修复后再提交操作。勿删除数据卷。 |
| 网页提示升级或没有聊天室 | 核对 `api/info` 两项新能力及静态资源版本，确认已更新后端和网页，刷新缓存。单人播放不显示聊天室。 |
| 网页能连，扩展不能连 | 核对授权主机、实际扩展 ID、后台容器生效的 `WEB_ORIGINS`，确认完整扩展来源未加尾斜杠。 |
| 扩展找不到播放器或只能聊天 | 在普通视频标签页先加载视频，再点工具栏图标并确认同版。切片、页面刷新或后台重启后需重新连接。跨域 iframe、直播、DRM、站点自绘控件不在本版保证范围。 |
| 无法发送或看不到弹幕 | 检查禁言、重连、视频就绪和个人屏蔽。每席位 5 秒最多 5 条，每条最多 160 个 UTF-16 单元。画面行数有限，YouTube 嵌入和画中画请查看网页聊天室。 |
| 已连接但无法播放 | 各设备先单人验证 HTTPS 直链、解码和拖动能力。浏览器阻止自动播放时点击「进入观影」。 |
| 直链能播但无法跳转 | 检查源站 Range 请求和 206 响应、索引及编码；房间里有成员不支持定位时会限制共同操作。 |
| 清单或分片失败 | 核对 MIME、清单相对路径和所有分片的跨域响应头。无后缀地址需支持跨域 HEAD 且返回正确 MIME。浏览器缺少 MSE、编解码器或源站拒绝访问时请换源。 |
| 嵌入失败 | 检查平台是否允许嵌入，来源策略是否允许 iframe 发送网页来源。直播、受保护媒体与普通网页不保证可播放。 |

单实例最多 100 间房、256 个连接，每个连接每秒最多 40 帧、每帧最多 16 KiB。客户端每 5 秒发送心跳，超过 25 秒未收到回应会尝试恢复。服务端在约 35～40 秒无消息后清理连接。

## 生成部署包

在完整源码根目录执行。需要 Node.js、npm、`zip` 和 `tar`。脚本按文件类型和路径收集发布内容，输出至 `releases/v<版本号>/`，**同版本重打会更新同名文件**。构建前检查源码目录没有私有文件，不要把实际服务器地址或密钥写进网页构建变量。

```sh
(
  set -eu
  npm ci
  VITE_DEFAULT_SERVER= npm run check
  node deploy/package.mjs
)
```

| 文件 | 上传目标 |
| --- | --- |
| `syncreel-pages.zip` | 静态站，顶层为 `index.html` 和 `assets/`，不预设服务器 |
| `syncreel-server-ip.tar.gz` | 公网 IP 后端，只带网页工作区的包清单，不包含网页源码或静态资源 |
| `syncreel-d7.tar.gz` | 域名同机部署，含网页源码、服务端、共享模块和构建配置 |
| `syncreel-extension.zip` | 桌面浏览器本机解压加载；顶层含 `manifest.json`、`worker.js`、`content.js` 和面板资源 |

上传前用 `unzip -l` 或 `tar -tzf` 核对内容。两个服务器包均应包含 `deploy/README.md` 和各自的示例模板，不应包含真实 `.env`、密钥或证书。
