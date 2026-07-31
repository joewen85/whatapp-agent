# WhatApp Agent

可在 Windows 11、macOS 和 Docker 上运行的 WhatsApp 智能客服服务。项目包含：

- WhatsApp Cloud API 或非官方 whatsapp-web.js 收发消息
- OpenAI Responses API 工具调用 Agent
- 产品图片、价格与链接的确定性发送
- 客户需求保存、会话历史和人工接管
- SQLite 持久化队列、Webhook 去重和失败重试
- MCP v2 `2026-07-28` 无状态 HTTP 接口
- 跨平台运维 CLI
- 不需要外部密钥的完整模拟模式

## WhatsApp渠道选择

本项目选择 [whatsapp-web.js](https://github.com/pedroslopez/whatsapp-web.js) 作为非官方渠道。它与现有Node.js/TypeScript架构直接兼容，支持二维码登录、本地会话持久化、文本和图片发送；相比WPPConnect依赖更少，适合个人和单实例小微企业部署。

通过 `.env` 的一个字段选择渠道：

| 配置 | 渠道 | 入站方式 | 适用场景 |
|---|---|---|---|
| `WHATSAPP_TRANSPORT=mock` | 本地模拟 | 模拟接口/CLI | 开发测试，不发送真实消息 |
| `WHATSAPP_TRANSPORT=cloud` | 官方Cloud API | Meta Webhook | 合规、稳定、正式业务 |
| `WHATSAPP_TRANSPORT=webjs` | 非官方WhatsApp Web | 浏览器会话事件 | 个人、小微企业、低发送量 |

`webjs` 不是Meta官方接口，WhatsApp页面更新可能导致短期中断，自动化、批量发送或异常行为可能触发封号。建议使用独立业务号码、控制发送频率、只回复主动联系的客户，并保留切换回 `cloud` 的能力。

## 当前状态

默认 `.env` 使用模拟 OpenAI 和模拟 WhatsApp，安装依赖后即可运行完整工作流。模拟产品带有 `Demo` 标识，切换生产前必须导入真实产品。

```bash
npm install
npm run check
npm run dev
```

服务地址：

- 健康检查：`http://127.0.0.1:3000/health`
- WhatsApp Webhook：`http://127.0.0.1:3000/webhooks/whatsapp`
- 本地模拟：`http://127.0.0.1:3000/api/simulate`
- MCP v2：`http://127.0.0.1:3000/mcp`

另一个终端运行完整模拟：

```bash
npm run smoke
```

或者通过 HTTP：

```bash
curl -X POST http://127.0.0.1:3000/api/simulate \
  -H 'Content-Type: application/json' \
  -d '{"from":"demo-1001","text":"需要家用逆变器，预算6000，数量2台"}'
```

## 架构

```text
WhatsApp Cloud API
  -> POST /webhooks/whatsapp
  -> SQLite durable inbox queue
  -> background worker
  -> OpenAI or mock agent
  -> authoritative product lookup
  -> WhatsApp image + caption/link + final reply

WhatsApp Web.js (unofficial)
  -> linked Chrome session
  -> durable SQLite inbox queue
  -> the same agent and product workflow
  -> WhatsApp Web text/image reply

Codex / MCP client
  -> POST /mcp (MCP 2026-07-28, stateless)
  -> fresh MCP server instance per request
  -> the same product, customer and WhatsApp services
```

MCP传输不保存会话状态，不使用 `initialize/initialized`，也不返回 `Mcp-Session-Id`。每个请求必须携带协议版本、自描述 `_meta` 信封、`Mcp-Method` 头；工具调用还必须携带 `Mcp-Name`。旧版MCP请求会被明确拒绝。

业务数据是显式持久状态，通过工具参数中的 `customerId` 查询，不隐藏在MCP传输会话中。

## Codex接入

先启动服务，再注册无状态 HTTP MCP：

```bash
codex mcp add whatapp-agent --url http://127.0.0.1:3000/mcp
```

生产环境设置 `MCP_BEARER_TOKEN` 后，让 Codex 从环境变量读取令牌：

```bash
export WHATSAPP_MCP_TOKEN='replace-with-a-long-random-token'
codex mcp add whatapp-agent \
  --url https://your-domain.example/mcp \
  --bearer-token-env-var WHATSAPP_MCP_TOKEN
```

Windows PowerShell：

```powershell
$env:WHATSAPP_MCP_TOKEN = "replace-with-a-long-random-token"
codex mcp add whatapp-agent `
  --url https://your-domain.example/mcp `
  --bearer-token-env-var WHATSAPP_MCP_TOKEN
```

可用工具：

- `search_products`
- `simulate_customer_message`
- `send_whatsapp_text`
- `send_whatsapp_product`
- `save_customer_requirement`
- `get_customer_context`
- `set_human_handoff`

官方Cloud API或非官方Web.js的真实发送都需要显式设置 `MCP_ALLOW_SEND=true`。读取、模拟和数据库操作不受这个发送开关影响。

## 产品数据

生产数据格式参考 `data/products.example.json`。金额使用最小货币单位，例如人民币 `599900` 表示 `5999.00 CNY`。

```bash
npm run cli -- products import /absolute/path/products.json
npm run cli -- products list
npm run cli -- products list --query 逆变器
```

每个产品必须包含：

```json
{
  "id": "stable-product-id",
  "sku": "SKU-001",
  "name": "Product name",
  "description": "Authoritative description",
  "category": "category",
  "priceCents": 10000,
  "currency": "CNY",
  "imageUrl": "https://public.example/product.jpg",
  "productUrl": "https://shop.example/product",
  "tags": ["keyword"],
  "active": true
}
```

Cloud模式下图片必须是Meta可以访问的公开HTTPS地址；Web.js模式下图片必须是运行服务能够访问的HTTP/HTTPS地址。Agent只能返回数据库中存在的产品ID，后端发送前会再次校验。

## Meta WhatsApp配置

1. 在 Meta Developer 创建 App，并启用 WhatsApp Cloud API。
2. 准备 WhatsApp Business Account 和 Phone Number ID。
3. 将回调地址配置为 `https://your-domain.example/webhooks/whatsapp`。
4. Meta验证令牌填写与 `WHATSAPP_VERIFY_TOKEN` 相同的值。
5. 订阅 WhatsApp `messages` Webhook 字段。
6. 从 Meta App Dashboard 复制当前 Graph API 版本到 `WHATSAPP_GRAPH_API_VERSION`，不要猜测版本。
7. 配置访问令牌、Phone Number ID 和 App Secret。
8. 将 `WHATSAPP_TRANSPORT` 改为 `cloud`。

```dotenv
WHATSAPP_TRANSPORT=cloud
WHATSAPP_ACCESS_TOKEN=...
WHATSAPP_PHONE_NUMBER_ID=...
WHATSAPP_GRAPH_API_VERSION=vXX.X
WHATSAPP_VERIFY_TOKEN=...
WHATSAPP_APP_SECRET=...
WHATSAPP_VERIFY_SIGNATURE=true
```

服务使用 `X-Hub-Signature-256` 验证 Webhook 原始请求体。Webhook先持久化再返回200，AI处理不会阻塞Meta确认。发送失败不会在HTTP层盲目重试，避免重复发送；持久化动作状态会保护正常的Webhook重放。

本系统回复由客户消息触发，属于客服对话流。窗口外主动消息和模板消息需要另行按Meta当前政策配置。

## 非官方WhatsApp Web.js配置

先在 `.env` 选择 `webjs`：

```dotenv
WHATSAPP_TRANSPORT=webjs
WHATSAPP_WEBJS_SESSION_PATH=./data/whatsapp-webjs
WHATSAPP_WEBJS_CLIENT_ID=customer-service
WHATSAPP_WEBJS_HEADLESS=true
WHATSAPP_WEBJS_NO_SANDBOX=false
WHATSAPP_WEBJS_READY_TIMEOUT_MS=120000
WHATSAPP_WEBJS_CHROME_PATH=
WHATSAPP_WEBJS_PROXY_URL=
```

macOS和Windows会自动寻找已安装的Google Chrome。也可以显式指定：

```dotenv
# macOS
WHATSAPP_WEBJS_CHROME_PATH=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome

# Windows 11（dotenv中建议使用正斜杠）
WHATSAPP_WEBJS_CHROME_PATH=C:/Program Files/Google/Chrome/Application/chrome.exe
```

启动后，终端会显示二维码。在手机WhatsApp打开“设置/已关联的设备/关联设备”并扫码。扫码成功后会话保存在 `WHATSAPP_WEBJS_SESSION_PATH`，正常重启无需重复扫码。

```bash
npm run dev
```

如果使用Docker，镜像已内置Chromium并自动配置浏览器路径和沙箱参数：

```bash
docker compose up --build
docker compose logs -f whatapp-agent
```

会话目录包含可登录账号的敏感材料，不要提交Git、发送给他人或放入不受控的共享备份。同一个会话目录不能同时被服务进程和另一个CLI进程打开。Web.js模式只处理一对一文字消息，忽略群聊、状态消息、媒体消息和自己发送的消息。

当前 `npm audit` 会报告 `whatsapp-web.js -> archiver` 远程会话归档链中的 `brace-expansion` 拒绝服务公告。项目固定使用 `LocalAuth`，不调用归档路径，也不向依赖传入glob模式；上游暂无兼容修复，审计建议的强制修复会降级到过旧协议版本。升级依赖时应重新审计并优先移除该残余风险。

如需让浏览器流量经过本机 `7890` 代理：

```dotenv
# macOS/Windows直接运行
WHATSAPP_WEBJS_PROXY_URL=http://127.0.0.1:7890

# Docker中访问宿主机代理
WHATSAPP_WEBJS_PROXY_URL=http://host.docker.internal:7890
```

## OpenAI配置

设置API密钥和你账号可用的模型，然后切换提供方：

```dotenv
AI_PROVIDER=openai
OPENAI_API_KEY=...
OPENAI_MODEL=your-available-model
```

Agent提供四个内部工具：产品搜索、单产品读取、保存客户需求、人工转接。最终回复使用JSON Schema结构化输出；产品价格、图片和URL不允许来自模型记忆。

## CLI

```bash
npm run cli -- simulate --from 1001 --text "需要逆变器，预算6000"
npm run cli -- conversation show --customer 1001
npm run cli -- requirements save --customer 1001 --budget 6000 --quantity 2台
npm run cli -- handoff on --customer 1001 --reason "需要定制报价"
npm run cli -- handoff off --customer 1001
npm run cli -- send-product --to 1001 --product PRODUCT_ID
npm run cli -- send-text --to 1001 --text "消息内容"
```

CLI参数中不要放访问令牌。客户正文可能进入终端历史，正式运营建议使用会话ID操作。

## Docker

```bash
docker compose up --build
docker compose ps
```

SQLite文件保存在命名卷 `whatapp-agent-data`。当前存储适用于单实例部署；如果需要多个服务实例水平扩展，MCP层已经无状态，但业务存储应替换为共享PostgreSQL，队列应替换为共享任务系统。

Web.js会话也保存在该命名卷的 `/app/data/whatsapp-webjs`。容器首次启动时通过 `docker compose logs -f whatapp-agent` 查看并扫描二维码。

## Windows 11

建议安装 Node.js 24、Git 和 Docker Desktop。可直接在 PowerShell运行：

```powershell
npm install
npm run check
npm run dev
```

也可以使用 WSL2。项目本身不依赖macOS路径，除Codex本地注册命令中的URL外，两套系统配置相同。

## 生产检查

生产环境会强制执行以下配置：

- `ENABLE_SIMULATOR=false`
- 至少16字符的 `MCP_BEARER_TOKEN`
- MCP Host和Origin允许列表
- Cloud模式所需的Meta令牌、号码ID、Graph版本和App Secret
- Web.js模式的独立号码、持久会话卷和浏览器运行监控
- OpenAI模式所需的API密钥

还应在反向代理配置TLS、请求大小限制、速率限制、访问日志脱敏、数据库备份和告警。不要提交 `.env`、客户消息数据库或任何令牌。

## 验证

```bash
npm run check
```

测试覆盖配置失败、产品搜索、数据库队列、消息去重、Webhook签名、完整产品回复、人工接管、OpenAI函数调用、Web.js二维码状态/入站过滤/图片发送/网络重试，以及MCP v2无会话请求和旧协议拒绝。

## 规范资料

- [MCP 2026-07-28发布说明](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
- [MCP 2026-07-28规范](https://modelcontextprotocol.io/specification/2026-07-28)
- [MCP TypeScript Server SDK v2](https://www.npmjs.com/package/@modelcontextprotocol/server)
- [WhatsApp Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api/)
- [OpenAI工具调用](https://developers.openai.com/api/docs/guides/tools)
