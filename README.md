# Deno 原生项目代码读取服务

一个单文件、只读的项目源码共享服务，不依赖 npm、第三方模块或数据库。服务监听 `127.0.0.1:8500`，通过 Caddy 对外提供：

```text
https://hc.lxc.nya.je:24687/code/
```

访问 `/code/` 会打开简易管理前端；在前端输入管理员 Token，可以查看项目、创建临时只读分享、复制链接和撤销授权。打开带临时 Token 的浏览器链接，则会显示文件浏览器，可以查看文件清单和源码。

## 1. 项目目录与 API 名称可以不同

`CODE_ROOT` 下的一级子目录是实际磁盘目录。默认情况下，API 项目名等于目录名：

```text
/srv/projects/
├── map-project/        # 默认 API 名称也是 map-project
│   └── server.ts
├── pics-grid-tool/
│   └── server.ts
└── encrypted-chat/
    └── server.ts
```

如果希望 API 名称不同于实际目录名，设置 `CODE_PROJECTS` 环境变量，使用 JSON 对象映射 **API 项目名:实际目录名**：

```bash
export CODE_PROJECTS='{"map-api":"map-project","pics-api":"pics-grid-tool","chat":"encrypted-chat"}'
```

此时：

- 前端显示 `map-api`、`pics-api`、`chat`。
- API URL 使用 `/code/map-api`、`/code/pics-api`、`/code/chat`。
- 服务实际读取 `/srv/projects/map-project`、`/srv/projects/pics-grid-tool`、`/srv/projects/encrypted-chat`。
- `CODE_PROJECTS` 一旦设置，就只公开映射中列出的项目，不会自动开放其他目录。

映射值必须是 `CODE_ROOT` 下的**一级目录名**，不支持 `../` 或任意绝对路径。API 名称和目录名仅允许字母、数字、点、下划线和连字符，且必须以字母或数字开头。

如果不设置 `CODE_PROJECTS`，服务自动扫描 `CODE_ROOT` 下符合规则的一级目录，并直接把目录名作为 API 名称。

## 2. 环境变量

| 环境变量 | 必需 | 默认值 | 用途 |
|---|---:|---|---|
| `CODE_TOKEN` | 是 | 无 | 管理员主 Token，至少 32 字节 |
| `CODE_ROOT` | 否 | `./code` | 项目根目录 |
| `CODE_PROJECTS` | 否 | 自动扫描目录 | API 名称到实际目录名的 JSON 映射 |
| `PORT` | 否 | `8500` | 本地监听端口 |
| `PUBLIC_BASE_URL` | 否 | 根据请求推导 | 对外分享 URL 前缀，建议明确设置为 HTTPS URL |

生成管理员 Token：

```bash
openssl rand -hex 32
```

启动示例：

```bash
export CODE_TOKEN='替换为64位十六进制字符串'
export CODE_ROOT='/srv/projects'
export CODE_PROJECTS='{"map-api":"map-project","pics-api":"pics-grid-tool","chat":"encrypted-chat"}'
export PORT='8500'
export PUBLIC_BASE_URL='https://hc.lxc.nya.je:24687/code'

deno run \
  --allow-net=127.0.0.1:8500 \
  --allow-read=/srv/projects \
  --allow-env=CODE_TOKEN,CODE_ROOT,CODE_PROJECTS,PORT,PUBLIC_BASE_URL \
  server.ts
```

如果要采用默认的“目录名即 API 名称”模式，删除 `CODE_PROJECTS` 环境变量及 `--allow-env` 中的 `CODE_PROJECTS` 即可。

服务只监听 `127.0.0.1:8500`，由 Caddy 反向代理对外提供 HTTPS。Deno 的文件读取权限仅授予 `CODE_ROOT`。

## 3. Caddy 配置

将以下路由放入现有站点配置，与 `/chat`、`/pics`、`/map` 路由并列：

```caddyfile
@codeRoot path /code
handle @codeRoot {
    redir /code/ 308
}

handle /code/* {
    reverse_proxy 127.0.0.1:8500
}
```

**必须保留 `/code` 前缀，不要使用 `handle_path`**，因为 `handle_path` 会剥掉路径前缀。

## 4. 前端使用

打开：

```text
https://hc.lxc.nya.je:24687/code/
```

输入 `CODE_TOKEN` 后点击“连接”。前端会读取项目映射并列出可分享项目。选择一个或多个项目，设定有效期和备注，然后点击“生成只读分享链接”。

每个项目会提供两种 URL：

- **读取链接**：`/code/{api项目名}?token=...`，直接返回 JSON 文件清单，适合交给 ChatGPT 或其他程序读取。
- **网页文件浏览器**：`/code/?token=...&project={api项目名}`，打开网页界面，可点选文件并查看源码。

管理前端不会把管理员主 Token 写入 URL、Cookie 或浏览器持久化存储；它只在当前页面运行期间保存在 JavaScript 内存中。刷新页面后需要重新输入。

页面还会列出当前进程中有效的临时授权，并允许撤销。临时 Token 只在内存保存，服务重启后全部失效。

## 5. API 接口

所有管理员接口必须使用请求头 `Authorization: Bearer <CODE_TOKEN>`，不接受通过 URL 查询参数传递管理员主 Token。

| 方法 | URL | 功能 |
|---|---|---|
| GET | `/code/_admin/projects` | 管理员获取可用项目及目录映射 |
| GET | `/code/_admin/tokens` | 管理员查看活动中的临时 Token 元数据 |
| POST | `/code/token` | 创建临时只读 Token |
| POST | `/code/revoke` | 撤销临时 Token |
| GET | `/code/?token=...` | 临时 Token 可访问的项目列表（JSON 请求） |
| GET | `/code/{project}?token=...` | 递归文件清单 |
| GET | `/code/{project}?token=...&hash=1` | 文件清单并计算 SHA-256 |
| GET | `/code/{project}/{file_path}?token=...` | 读取 UTF-8 文本文件 |

创建 Token 示例：

```bash
curl -sS -X POST 'http://127.0.0.1:8500/code/token' \
  -H "Authorization: Bearer $CODE_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"projects":["map-api","chat"],"expires_in":3600,"label":"代码分析"}'
```

请求参数：

- `projects`：API 项目名数组，必填，1–50 个。
- `expires_in`：有效期秒数，默认 3600，范围 60 秒至 7 天。
- `label`：可选备注，最多 80 个字符。

撤销 Token 可以传 `id`（前端使用）或完整 `token`：

```bash
curl -sS -X POST 'http://127.0.0.1:8500/code/revoke' \
  -H "Authorization: Bearer $CODE_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"临时Token的ID"}'
```

## 6. 安全限制

- 只读服务，没有上传、覆盖、删除或任意写入接口。
- 临时 Token 可以设置有效期、限定项目范围，并支持主动撤销。
- 管理员主 Token 只通过 `Authorization` 请求头使用，不会出现在分享 URL。
- 前端没有第三方脚本、字体或图片依赖；使用严格 CSP nonce。
- 排除 `.env*`、私钥、凭据/秘密文件、`.git`、`node_modules`、缓存和虚拟环境目录。
- 拒绝符号链接和路径穿越。
- 单文件读取上限 8 MiB，只返回 UTF-8 文本；二进制文件不会作为文本返回。
- 同时处理的请求最多 8 个；目录清单最多 10,000 个文件、5,000 个目录，最大目录深度 24。
- 响应使用 `Cache-Control: no-store`。

**注意：** 临时 Token 位于分享 URL 的查询参数中。不要让 Caddy 或其他前置代理原样记录完整请求 URL（尤其是 query string）。如果启用访问日志，请配置脱敏，避免把分享 Token 写入日志。
