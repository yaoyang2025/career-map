# Railway 部署（career-map-production）

> 现状（2026-12-03 晚 v2.12 复核）：`https://career-map-production.up.railway.app` **已是当前构建 + 生产凭据**。
> v2.11 当时探测到的「v2.5 旧构建」结论已被推翻（用户完成重部署），保留在第 2 节作为排障对照。

## 1. v2.12 生产实测（当前事实）

| 探测 | 线上返回 | 判定 |
|---|---|---|
| `GET /api/health` | `{"ok":true,"version":"v2.10"}` | ✅ 契约正确（本仓库 v2.12 部署后应为 `v2.12`） |
| `GET /api/config` | `paymentReady=true`、`gateway=https://openapi.alipay.com/gateway.do`、`signType=RSA2`、`notifyUrl=已配置`、`returnUrl=https://career-map-production.up.railway.app/return`、`credentialSource=环境变量`、`sellerConfigured=true`、`missing=[]` | ✅ 生产凭据齐全 |
| 静态页字节 | `/` 16617B、`/product` 3016B、`/return` 4431B、`/result` 4482B | ✅ 与仓库逐字节相同（就是当前前端） |
| `POST /api/order/create` | 200 + `paymentHtml` | ✅ 可建单 |
| 收银台 | 浏览器提交表单 → `https://excashier.alipay.com/standard/auth.htm?payOrderId=…`，收款方「*耀扬」9.90 元 | ✅ **生产签名被支付宝接受**（截图 `docs/evidence/prod-cashier-2026-12-03.png`） |
| `POST /api/order/reconcile` | `{"status":"PENDING_UNCERTAIN","source":"query_failed"}` | ⚠️ **`alipay.trade.query` 失败**，见第 4 节 |

## 2. 「线上不是这份代码」的排障对照（v2.11 历史）

| 探测 | 旧构建返回 | 本仓库应为 |
|---|---|---|
| `GET /api/health` | `{"status":"ok","time":"…","payment_ready":false,"price":"9.90","note":"支付未接入：缺 AIPAY_APP_ID / AIPAY_PRIVATE_KEY / AIPAY_ALIPAY_PUBLIC_KEY"}` | `{"ok":true,"version":"v2.12"}` |
| `GET /api/config` | 404 `{"message":"接口不存在"}` | 200，含 `paymentReady` / `configSummary` |
| `POST /api/order/create` | 404 | 200 + `paymentHtml`（凭据齐全时） |
| `GET /product` `/return` `/result` | 全部 404 | 200 |
| `GET /web/index.html` | 404 | 200 |
| `/ ` 的 `#confirm` | 仅提示「未上线…」，源码里是 `// 上线后：服务端创建订单…` 的空实现 | 调 `/api/order/create` 并渲染收银台表单 |

旧构建用 `AIPAY_*` 变量名，本仓库用 `ALIPAY_*`；两边**不能混用**。

## 3. 重新部署（三选一）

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

仓库根已附 `railway.json`（builder=DOCKERFILE、startCommand=`node server/server.js`、healthcheckPath=`/api/health`、失败重启）与 `Procfile`（`web: node server/server.js`），
连仓库后平台应自动采用；若控制台里还留着旧构建的启动命令，以 `railway.json` 为准重新 Deploy 一次。

## 4. 环境变量（Railway → Variables）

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

## 5. 部署后自检（必须全绿才对外发链接）

```bash
BASE=https://career-map-production.up.railway.app
curl -s $BASE/api/health                  # 期望 {"ok":true,"version":"v2.12"}
curl -s $BASE/api/config                  # paymentReady:true, missing:[], returnUrl 指向公网域名
curl -s -o /dev/null -w '%{http_code}\n' $BASE/product   # 200
curl -s -o /dev/null -w '%{http_code}\n' $BASE/return    # 200
curl -s -o /dev/null -w '%{http_code}\n' $BASE/result    # 200
```

然后在浏览器里走一遍：查词 → `#unlock` → `#confirm` → 支付宝收银台 → 付款 → `/return` 解锁 → 下载报告。
**验收口径**：解锁必须来自服务端查单/验签（`runtime/orders.json` 里 `source=query|notify`），不能只看前端跳转。

## 6. 生产查单失败怎么定位（v2.12）

症状：`POST /api/order/reconcile {outTradeNo}` 返回
`{"status":"PENDING_UNCERTAIN","source":"query_failed","detail":"40004 | ACQ.XXX | …"}`，
`GET /api/order/status` 仍是 `PENDING`，前端显示「核验仍在进行」。此时**不发货**，由 `ALIPAY_NOTIFY_URL` 的异步通知兜底。

`detail` 由 `server/alipay_gateway_impl.js` 的 `queryOrder()` 拼出（`code | subCode | subMsg`，截断 160 字），
同时写进 `runtime/orders.json` 日志（`status=PENDING_UNCERTAIN`、`reason=QUERY_FAILED`、`detail=…`），回跳页也会显示该诊断。

| `detail` 里出现 | 大概率原因 | 处理 |
|---|---|---|
| `ACQ.TRADE_NOT_EXIST` | 订单号不属于该 appId（在沙箱/另一个 appId 下建的），或订单早已关闭 | 用线上 `/api/order/create` 现建一单再查 |
| `isv.insufficient-isv-permissions` / `ACCESS_FORBIDDEN` | 产品开通未生效 / 未签约查询接口 | 等签约生效，或去商家平台补全收款信息 |
| `isv.invalid-app-id` | `ALIPAY_APP_ID` 与私钥不配套 | 核对 Variables 与开放平台应用 |
| `isv.invalid-signature` | 私钥与上传的应用公钥不是一对 | 重跑 `make-prod-env.js` + `sigcheck.js`，必要时重置密钥 |
| 无 `detail`、`source=query_exception` | 出网被拦 / 超时 | 检查 Railway 出网与网关地址 |

```bash
curl -s -X POST $BASE/api/order/reconcile -H 'content-type: application/json' \
  -d '{"outTradeNo":"<线上建单返回的单号>"}'
```

## 7. 已知外部依赖（不是代码问题）

- **签约尚未生效**：产品开通状态仍是「已提交等待生效」。v2.12 实测**页面支付已被生产收银台接受**（能打开收银台、金额与收款方正确），
  但 `alipay.trade.query` 仍失败——两者互不矛盾，排查见第 6 节；若付款被拒，同样先看 `detail`。
- 生产网关 `https://openapi.alipay.com/gateway.do`；**不要**把沙箱网关或 `.alipay-sandbox.json` 带进线上容器。
- 首次生产收款前，建议在商家平台补全收款信息：https://b.alipay.com/page/ar-center/ar-manage

## 8. 回滚

```bash
railway status           # 看当前 deployment
railway rollback         # 回到上一个可用的 deployment
```
或在 Railway 控制台 Deployments 里 Redeploy 旧版本。回滚后 `/api/health` 会重新变成旧契约，属预期。

## 9. 安全边界

- 私钥只存在于 Railway Variables 与你的本机，不进仓库、不进镜像、不进日志。
- 若曾在聊天/工单/截图中暴露过私钥，按泄露处理：开放平台重置密钥 → 重新 `make-prod-env.js`。
- `.env.production`、`.alipay-sandbox.json`、`runtime/`、`reports/` 均已在 `.gitignore` / `.dockerignore` 中排除。
