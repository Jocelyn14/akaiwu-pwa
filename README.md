# FRAME INDEX

“阿凱巫”个人胶片档案 PWA。桌面端用于整卷导入，手机端用于浏览、收藏、标签、检索和整理投稿候选。百度网盘连接器只读取用户选择的文件夹；扫描原片不会持久上传到 FRAME INDEX，Storage 只保存派生 JPEG 预览。

## 本地应用

要求 Node.js 22、Corepack 和 pnpm。只体验浏览器 IndexedDB 档案时，不需要 Supabase 或连接器：

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd dev
```

要运行本地假百度连接器，先启动项目本地 Supabase（需要 Docker Desktop），再复制配置清单：

```powershell
pnpm.cmd exec supabase start
Copy-Item .env.example .env
pnpm.cmd exec supabase status
```

把 `supabase status` 输出中的 anon key 和 service_role key 分别填入 `.env` 的 `VITE_SUPABASE_ANON_KEY` 与 `SUPABASE_SERVICE_ROLE_KEY`。迁移会建立没有初始密码、不能绕过 RLS 的 `frame_index_connector` 数据库角色；使用管理员身份进入本地数据库的交互式 `psql`，执行 `\password frame_index_connector` 设置独立随机密码（不要把密码放进命令历史）。将 URL 编码后的密码填入 `DATABASE_URL=postgresql://frame_index_connector:<密码>@127.0.0.1:54322/postgres`。保留 `SUPABASE_URL=http://127.0.0.1:54321`；`SUPABASE_INTERNAL_URL=http://kong:8000` 只供 Compose。首次部署可用以下命令生成一个 32 字节 Base64 密钥并填入 `CREDENTIAL_ENCRYPTION_KEY`：

```powershell
$credentialBytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Fill($credentialBytes)
[Convert]::ToBase64String($credentialBytes)
```

保持 `NODE_ENV=development`、`BAIDU_PROVIDER_MODE=fake`、`VITE_BAIDU_CONNECTOR_BASE_URL=/api` 和 `BAIDU_CONNECTOR_DEV_TARGET=http://127.0.0.1:8787`；假模式不需要百度 client ID/secret。连接器开发脚本读取仓库根目录 `.env`，Vite 仅在开发服务器内把同源 `/api` 代理到经过回环地址校验的连接器目标，不启用生产代理或跨域放行。分别在两个 PowerShell 终端运行：

```powershell
pnpm.cmd dev:connector
pnpm.cmd dev
```

不要把已填写的 `.env`、服务角色密钥、百度密钥、OAuth token 或加密密钥提交到 Git。`VITE_SUPABASE_ANON_KEY` 是浏览器公开密钥，但仍应与目标环境匹配。

## 百度连接器配置

`.env.example` 是本地、Compose 与真实验收测试的完整键清单；`VITE_BAIDU_CONNECTOR_BASE_URL` 可省略，此时 PWA 同样使用 `/api`。HTTP 模式会在启动时校验并缺一即停：

- 使用专用 `frame_index_connector` 角色的 PostgreSQL `DATABASE_URL`、Supabase 内部 URL 和服务角色密钥；连接器启动时拒绝 `postgres` 与 `supabase_admin` 数据库用户；
- 单密钥部署使用可解码为恰好 32 字节的 `CREDENTIAL_ENCRYPTION_KEY`；轮换部署改用 `CREDENTIAL_ACTIVE_KEY_VERSION` 与 `CREDENTIAL_ENCRYPTION_KEYS`；
- HTTPS `FRAME_INDEX_PUBLIC_URL` 和已注册的 HTTPS `BAIDU_REDIRECT_URI`；
- 经过批准的授权、token、文件和多媒体 API URL；
- 百度 client ID 和 client secret。

HTTP URL 不允许携带内嵌凭据、查询串或片段。`BAIDU_PROVIDER_MODE=fake` 仅用于非生产测试，`NODE_ENV=production` 会拒绝启动。连接器默认监听容器内 `8787`，应用容器通过同一 Supabase Docker 网络访问它；生产 compose 不映射该端口到宿主机。

当前 token refresh 锁是进程内锁，生产连接器必须保持单副本；在引入数据库 advisory lock 或其他共享锁之前，不得横向扩容连接器。

密钥轮换采用 `CREDENTIAL_ENCRYPTION_KEYS=1:<32字节Base64>,2:<32字节Base64>` 与 `CREDENTIAL_ACTIVE_KEY_VERSION=2`。启动时会严格拒绝重复版本、无效 Base64、缺少活动版本，或同时设置单密钥与 keyring；新 OAuth/刷新写入使用活动版本，旧版本仅用于解密历史 token。确认所有凭据已通过重新连接或刷新写成新版本后，才可从 keyring 删除旧版本；密钥及 keyring 均不得进入备份或 Git。

递归同步按 2核4GB 单实例设置硬上限：10,000 个文件夹、100,000 个文件、20,000 页、64 MiB 文件/文件夹元数据和 100,000 个 diff 项。任一上限超出时整次计划以 `SYNC_LIMIT_EXCEEDED` 终止，不会发布部分 diff；正常分页顺序不变。

## 自托管部署

先按 Supabase 官方 Docker 自托管文档取得官方 compose 和 `.env`，仅启动本项目需要的 `db auth rest storage kong` 服务；关闭 Studio、Realtime、Analytics、Vector、Functions 和图片变换。在 Auth 中关闭公开注册，只允许管理员邀请。应用迁移位于 `supabase/migrations/`。

本地开发继续使用 `.env.example` 的 `localhost`、`8080/8443` 安全默认值。公开部署把 `.env.production.example` 复制为已被 Git 忽略的 `.env.production.local`，替换其中所有占位值，并保持主机名、标准端口和同源 callback 一致：

```dotenv
NODE_ENV=production
BAIDU_PROVIDER_MODE=http
FRAME_INDEX_HOST=frame-index.example.com
FRAME_INDEX_PUBLIC_URL=https://frame-index.example.com
FRAME_INDEX_HTTP_PORT=80
FRAME_INDEX_HTTPS_PORT=443
BAIDU_REDIRECT_URI=https://frame-index.example.com/api/baidu/oauth/callback
DATABASE_URL=postgresql://frame_index_connector:<URL编码密码>@db:5432/postgres
```

应用迁移后，以数据库管理员在交互式 `psql` 中执行 `\password frame_index_connector`。该角色只获得连接器所需表的显式权限及表级 RLS 策略；它没有 superuser、建库、建角色或 `BYPASSRLS`，也不能读取 `auth.users`、收藏夹等无关资料。部署环境不得把 `DATABASE_URL` 改回 `postgres` 或 `supabase_admin`。

`FRAME_INDEX_PUBLIC_URL` 必须与 Caddy 对外地址一致，callback 必须与百度控制台批准的地址完全一致。然后启动 Supabase 所需服务和应用：

```sh
docker compose up -d db auth rest storage kong
docker compose --env-file .env.production.local -f infra/docker-compose.app.yml up -d --build
```

Caddy 在 SPA fallback 之前将同源 `/api/*` 转发到连接器。连接器基于 Node 22 Debian、以非 root 用户运行，并安装 `libraw-bin`；`/tmp` 是不可执行、容量受限的临时卷。首次公开测试前建议使用至少 4 核 8GB，并完成 HTTPS、邮件验证、网关限流和跨设备同步验收。

## 数据与隐私

- JPEG 预览在浏览器内缩放至最长边 2048px、质量 0.82；远程 TIFF/RAW 在连接器临时目录转换后立即清理原片。
- PostgreSQL 公共表和 Storage 对象按 `auth.uid()` 行级隔离；`private.cloud_credentials` 不向 `PUBLIC`、`anon` 或 `authenticated` 开放。
- 本地导入预览路径为 `<用户 UUID>/<胶卷 UUID>/<照片 UUID>.jpg`；百度缓存预览路径为 `<用户 UUID>/baidu/<provider file ID>/<remote revision>.jpg`，bucket 不公开。
- PWA 只缓存配置的 Supabase origin 上 `previews` bucket 的签名/认证对象；Cache Storage 键保留 owner/object 路径但移除签名 query，最多 500 项、最长 7 天，并在退出账户、Auth `SIGNED_OUT` 或账户切换时清空。
- 百度 token 使用 AES-256-GCM 信封加密；新写入使用带 AAD 的 `v2` 格式，读取器兼容旧的无 AAD 信封以便平滑迁移，密钥只存在于运行环境。
- 收藏和标签切换先写 IndexedDB 队列，云端确认后清除；断开百度只删除凭据，不删除胶卷、照片、收藏或标签。
- 删除的胶卷进入 30 天回收站；服务端函数 `purge_expired_deleted_content()` 执行最终清理。

## 备份与恢复演练

数据库与 Storage 必须异机备份。脚本只接受绝对路径，并要求官方 Supabase compose 位于 `<SUPABASE_DIRECTORY>/docker/docker-compose.yml`：

```sh
./infra/backup.sh /srv/frame-index-backups /srv/supabase
./infra/restore.sh /srv/frame-index-backups/frame-index-YYYYMMDDTHHMMSSZ /srv/supabase
```

`backup.sh` 生成 PostgreSQL custom dump、dump 内容清单、源表/私有凭据/预览对象的备份前精确计数清单、Storage 文件字节清单、Storage 压缩包、恢复说明和 SHA-256 校验。它先创建 `storage.tar.gz`，再把这一确切归档提取到一次性 Docker 卷，用生产连接器镜像内的 Node/Sharp verifier 生成清单；每个普通文件都以相对路径、字节数和 SHA-256 写入确定性清单，空卷在数据库预览对象计数也为零时是有效快照，符号链接、路径逃逸、非普通文件、非 JPEG/不可完整解码对象、动画/多页对象及最长边超过 2048px 的对象都会失败。默认镜像名为 `frame-index-baidu-connector:local`（由应用 compose 构建）；使用其他制品名时设置 `FRAME_INDEX_CONNECTOR_IMAGE`。如 Storage 卷名不同，设置 `SUPABASE_STORAGE_VOLUME`。

备份脚本不能跨 PostgreSQL 与 Docker Storage 自动建立事务快照。运行前必须进入维护窗口并停止应用、连接器、预览 worker 及其他写入者，直到脚本完成；脚本会用数据库对象数与 tar 清单数拦截部分并发变化，但不能证明同数量对象未被替换。`CREDENTIAL_ENCRYPTION_KEY` 或轮换 keyring 有意不进入任何备份产物，必须保存在独立密钥系统中。恢复时没有原来的匹配密钥，历史加密 token 无法使用，用户必须重新连接百度。`restore.sh` 只能在隔离演练环境执行：它在 `pg_restore --clean` 或目标卷删除之前完成全部 checksum、dump 清单、计数清单语法、连接器镜像、一次性卷解包、完整 JPEG 解码、文件清单精确比较及预览计数检查；任一预检失败都保留当前数据库与目标 Storage。恢复后还会精确比较数据库计数、检查 `PUBLIC`/`anon` 私有权限、预览引用与 owner 前缀以及 Storage JPEG 元数据。PNG、TIFF、GIF、WebP、TIFF 系 RAW 和超 2048px JPEG 会被字节检查拒绝；纯字节检查无法证明一个尺寸不超过 2048px 的 JPEG 一定是派生预览，因此“没有语义上的小尺寸 JPEG 原片”仍依赖写入路径、数据库引用约束与操作纪律，不能由恢复脚本单独证明。最后还需人工通过 HTTPS 打开一个签名预览。

## 发布验证

稳定的本地发布门禁为：

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd -r test
pnpm.cmd lint
pnpm.cmd -r typecheck
pnpm.cmd -r build
pnpm.cmd exec supabase test db
pnpm.cmd test:e2e
git diff --check
```

`pnpm.cmd test:e2e` 先验证原有本地档案流程，再用真实 Fastify 路由和确定性假 provider 在桌面 Chrome、桌面 Edge、移动 Chrome 中走百度参考流程，包括离线打开胶卷、读取已缓存预览、保留收藏/标签并禁用远程操作。假流程不会访问百度，但其 PostgreSQL 仓库、Storage 签名对象和预览 worker 分别由内存仓库、静态 SVG 与就绪状态替身代替；它未完成真实 PostgreSQL、Storage 或预览 worker 的纵向验收。

真实账号门禁默认只在单独的 `real-baidu` 项目中显式跳过，不会在三个假流程项目重复执行。只有百度应用已获批、应用地址与 callback 均为 HTTPS、专用测试账号、干净预览 Storage 和一个**可销毁且不与个人资料混用**的测试文件夹已准备好，并填写 `.env.example` 中可由页面观察的账户标签、文件夹名称/完整路径、夹具名和服务端 secrets 后，才把四个确认开关及 `RUN_REAL_BAIDU` 设为 `1`。测试文件夹路径不能是网盘根目录；运行期间不得由其他客户端改动。文件夹只放两个不同主体的夹具：一个 JPEG 和一个 TIFF/RAW；`REAL_TEST_JPEG_FILENAME` 必须存在，`REAL_TEST_RENAMED_JPEG_FILENAME` 必须尚不存在，以便门禁制造且识别唯一一次远端变化。

门禁需要同一测试账号的短期 `REAL_TEST_MUTATION_ACCESS_TOKEN`，仅用于通过已获批百度应用的文件管理 API 把 JPEG 可逆重命名。令牌只注入本次命令的进程环境，不写入 `.env`、shell 历史、Playwright trace、截图或仓库；真实项目已关闭 trace 与失败截图。测试的 `finally` 会尽力恢复原文件名，但网络中断仍可能需要人工到这个可销毁文件夹清理，因此不要以真实个人目录运行。门禁会实际断言账户标签、文件夹完整路径、夹具文件名和重命名后的远端列表；不接收或声称验证页面无法观察的账号 ID、文件夹 ID 或 granted scopes。随后在可人工完成两次百度授权的桌面环境运行：

```powershell
pnpm.cmd test:e2e:baidu:real
```

该 headed/manual 门禁会等待 OAuth 实际返回应用，完成选目录、建卷、审阅/应用与 JPEG/TIFF/RAW 预览；随后经百度文件管理 API 实际改名、轮询远端列表直至改名可见，并要求手动同步计划明确显示“更新 1”及新文件名。它还会打开具体源文件链接，等待 Service Worker 接管后真正断网并重载页面，检查缓存预览、收藏、标签和远程按钮禁用状态，再联网完成断开/重连且确认标记未丢失，最后恢复原文件名并再次同步。缺少任一前置条件时只产生一次显式跳过且不得访问百度；发布记录必须写“百度真实账号联调未验收”，不得声称真实百度集成完成。
