# Railway 部署（v2.10 代码 → career-map-production）

> 现状（2026-12-03 实测）：`https://career-map-production.up.railway.app` 已上线，但跑的是 **v2.5 时代的旧构建**，
> 与仓库里的 v2.10 不是同一份服务端。证据见 `docs/evidence/public-03-pay-blocked.png` 与本文件第 1 节。

## 1. 为什么判断「不是同一份代码」

| 探测 | 线上返回 | 本仓库 v2.10 应为 |
|---|---|---|
| `GET /api/health` | `{"status":"ok","time":"…","payment_ready":false,"price":"9.90","note":"支付未接入：缺 AIPAY_APP_ID / AIPAY_PRIVATE_KEY / AIPAY_ALIPAY_PUBLIC_KEY"}` | `{"ok":true,"version":"v2.10"}` |
| `GET /api/config` | 404 `{"message":"接口不存在"}` | 200，含 `paymentReady` / `configSummary` |
| `POST /api/order/create` | 404 | 200 + `paymentHtml`（凭据齐全时） |
| `GET /product` `/return` `/result` | 全部 404 | 200 |
| `GET /web/index.html` | 404 | 200 |
| `/` 的 `#confirm` | 仅提示「未上线…」，源码里是 `// 上线后：服务端创建订单…` 的空实现 | 调 `/api/order/create` 并渲染收银台表单 |
| `GET /data/career_graph.json` | 200（`meta.version` v2.3） | 同（数据一致） |

线上旧构建用的是 `AIPAY_*` 变量名，本仓库用 `ALIPAY_*`；两边**不能混用**。

## 2. 重新部署 v2.10（三选一）

### A. CLI（最快，不依赖 Git）
```bash
npm i -g @railway/cli        # 若未安装
railway login                # 浏览器授权
railway link                 # 选中 career-map-production 项目
railway up                   # 在项目根执行：按 Dockerfile 构建并部署
```
- 构建走仓库 `Dockerfile`（node:20-alpine、非 root、HEALTHCHECK 打 `/api/health`）。
- 启动命令固定 `node server/server.js`；端口读 `process.env.PORT`（Railway 自动注入），无需改代码。

### B. GitHub 自动部署
把本目录推到仓库，Railway → Settings → Source 连接该仓库，Build = Dockerfile，Deploy 自动。

### C. 手动改启动命令（不用 Dockerfile 时）
Build Command: `npm ci --omit=dev`；Start Command: `node server/server.js`；Healthcheck Path: `/api/health`。

## 3. 环境变量（Railway → Variables）

先用本仓库脚本在**本机**生成单行 base64 版本，再粘贴进 Railway（**不要把 .env.production 提交到仓库**）：

```bash
node scripts/make-prod-env.js \
  --app-id 2021007129688064 \
  --private-key /path/app_private_key.pem \
  --alipay-public-key ~/.config/2021007129688064-alipayPublicKey.keytext \
  --seller-id 2088042238933691 \
  --base-url https://career-map-production.up.railway.app \
  --out .env.production
node scripts/sigcheck.js --env .env.production     # 必须 SIGCHECK: OK
```

粘贴这 10 个键（`PORT` 交给 Railway 自动注入，可不填）：

| 键 | 值 |
|---|---|
| `ALIPAY_APP_ID` | `2021007129688064` |
| `ALIPAY_APP_PRIVATE_KEY` | 单行 base64 主体（脚本产出） |
| `ALIPAY_PUBLIC_KEY` | 支付宝公钥单行 base64（脚本产出） |
| `ALIPAY_SELLER_ID` | `2088042238933691` |
| `ALIPAY_SIGN_TYPE` | `RSA2` |
| `ALIPAY_GATEWAY` | `https://openapi.alipay.com/gateway.do` |
| `PUBLIC_BASE_URL` | `https://career-map-production.up.railway.app` |
| `ALIPAY_NOTIFY_URL` | `https://career-map-production.up.railway.app/api/pay/notify` |
| `ALIPAY_RETURN_URL` | `https://career-map-production.up.railway.app/return` |
| `ALIPAY_APP_AUTH_TOKEN` | 不用（仅第三方代调用需要） |

> 容器内不要用 `mock_gateway.js`；`server/alipay_gateway_impl.js` 是唯一入口。

## 4. 部署后自检（必须全绿才对外发链接）

```bash
BASE=https://career-map-production.up.railway.app
curl -s $BASE/api/health                  # 期望 {"ok":true,"version":"v2.10"}
curl -s $BASE/api/config                  # paymentReady:true, missing:[], returnUrl 指向公网域名
curl -s -o /dev/null -w '%{http_code}\n' $BASE/product   # 200
curl -s -o /dev/null -w '%{http_code}\n' $BASE/return    # 200
curl -s -o /dev/null -w '%{http_code}\n' $BASE/result    # 200
```

然后在浏览器里走一遍：查词 → `#unlock` → `#confirm` → 支付宝收银台 → 付款 → `/return` 解锁 → 下载报告。
**验收口径**：解锁必须来自服务端查单/验签（`runtime/orders.json` 里 `source=query|notify`），不能只看前端跳转。

## 5. 已知外部依赖（不是代码问题）

- **签约尚未生效**：产品开通状态仍是「已提交等待生效」。在此之前，即使凭据齐全、表单能生成，收银台也可能拒绝该笔交易；
  此时 `/api/order/create` 会返回上游错误，页面不会假装成功。
- 生产网关 `https://openapi.alipay.com/gateway.do`；**不要**把沙箱网关或 `.alipay-sandbox.json` 带进线上容器。
- 首次生产收款前，建议在商家平台补全收款信息：https://b.alipay.com/page/ar-center/ar-manage

## 6. 回滚

```bash
railway status           # 看当前 deployment
railway rollback         # 回到上一个可用的 deployment
```
或在 Railway 控制台 Deployments 里 Redeploy 旧版本。回滚后 `/api/health` 会重新变成旧契约，属预期。

## 7. 安全边界

- 私钥只存在于 Railway Variables 与你的本机，不进仓库、不进镜像、不进日志。
- 若曾在聊天/工单/截图中暴露过私钥，按泄露处理：开放平台重置密钥 → 重新 `make-prod-env.js`。
- `.env.production`、`.alipay-sandbox.json`、`runtime/`、`reports/` 均已在 `.gitignore` / `.dockerignore` 中排除。
