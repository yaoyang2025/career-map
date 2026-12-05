# 专业就业地图（PAYATHON 2026 · Vibe Pay 主赛道）

> 定位：专业 × 地区产业分布 × AI 替代风险 × 职业进阶路径 的决策与成长型工具。
> 不做简历岗位匹配。主用户：考生/家长（填志愿）+ 在职蓝领/初级白领（下一步往哪走）。

## 当前状态（2026-12-05，v2.13：价格 ¥0.49 + 免费/付费分层 + 分省地图，付费内容全部服务端下发）
- 阶段：**P0 全部完成 + P1 支付能力在支付宝沙箱真实跑通（付款 / 查单 / 发货 / 退款回收）+ 产品签约已提交（待生效）+ 应用 `2021007129688064` 已 `ON_LINE`（已上线且配置完整）**；v2.13 起价格 **¥0.49**，免费层只给「相近职业 / 对口岗位」，**进阶路径 + AI 替代率 + 分省地图**只在订单 `DELIVERED` 且 token 校验通过后由 `GET /api/unlock` 下发。**人类动作剩三件：① 把 v2.13 重新部署到公网（线上仍是 v2.12 构建）② 首笔真实生产付费 ¥0.49（12/6 前）③ 读一次 `/api/order/reconcile` 的 `detail` 确认生产查单失败的 sub_code**。
- 公网 URL：**https://career-map-production.up.railway.app 已是当前构建 + 生产凭据**——`/api/health` → `{"ok":true,"version":"v2.10"}`（本仓库 v2.12 重新部署后应为 `v2.12`）、`/api/config` → `paymentReady=true` / `gateway=https://openapi.alipay.com/gateway.do` / `notifyUrl=已配置` / `returnUrl=https://career-map-production.up.railway.app/return` / `credentialSource=环境变量` / `missing=[]`；四个页面字节数与仓库逐字节相同（`/` 16617B、`/product` 3016B、`/return` 4431B、`/result` 4482B）。
- **生产收银台已验证可达**：`POST /api/order/create` → 200，浏览器提交 `paymentHtml` 后打开真实收银台 `https://excashier.alipay.com/standard/auth.htm?payOrderId=…`（收款方「*耀扬」9.90 元）→ **生产签名与签约状态被支付宝接受**，截图 `docs/evidence/prod-cashier-2026-12-03.png`。未付款前不发货。
- **已知生产缺陷（v2.12 已加诊断）**：`POST /api/order/reconcile` 返回 `{"status":"PENDING_UNCERTAIN","source":"query_failed"}`，即 `alipay.trade.query` 失败；现已把支付宝 `code/subCode/subMsg` 截断后写进响应 `detail` 与订单日志，回跳页也会显示「服务端核验诊断」。重新部署后调一次即可看到真实原因（若为签约未生效，需先解决再收款）。
- 真实有效付款：**生产 0 笔**；**沙箱 3 笔真实扣款 + 1 笔全额退款**（2 笔 ¥9.90，1 笔 v2.13 的 **¥0.49**，订单 `PMMX9XARXD70575689`；支付宝沙箱环境，不涉及真实资金，不构成赛事「真实有效付款」，也不冒充）。
- **v2.9 进展（签约提交）**：`alipay-cli` 登录态过期 → device flow 重新授权（首扫仅 `app:read`）→ `auth init` 报 `AUTH_AUTO_MISMATCH=SCOPE_MISMATCH` → 二次扫码拿到 `app:all,fast_instant_trade_pay:write`（确认码 838711；v2.13 已把价格与免费/付费分区改到 ¥0.49/分层）→ `auth wait` `AUTH_SUCCESS`；`mcc resolve-plan` 重签上下文凭据（`MCC_QUERY_RESULT=SUCCESS`、`matchType=UNIQUE`）；上传 3 张真实截图（首页 `/`、商品页 `/product`、支付宝沙箱收银台待付款页）→ `sign --product webpay --sales-code I1080300001000041203 --mcc-code A0003_B0112` 返回 `SIGN_APPLY_STATUS=SUBMITTED` / `SIGN_APPLY_RESULT=SUCCESS` / `FLOW:PC_WEB_SIGN_CONTINUE`；复查 `SIGN_STATUS=SIGN_SUBMITTED` + `FLOW:PC_WEB_SIGNED`。截图存 `docs/evidence/sign-{home,product,pay}.png`。
- **v2.9 前端改版**：首页新增 `#intro` 四张引导卡 + 示例 chip（点一下直接查）+「数据与口径」横条，`body.home` 桌面自适应 960px；新增商品页 `web/product.html`（`/product`、`/product.html` 路由）列出报告 5 板块与 ¥9.9 CTA；首页支持 `?q=<关键词>` 预填直达（商品页 CTA 即走此参数）。官方 Skill 2.0.3 重装后走完 `windows-entry → integration-bootstrap → resolve-project → framework-resolve → prepare → env integration-check`，`sandbox ensure` **真实创建沙箱应用**（`.alipay-sandbox.json`，网关 `openapi-sandbox.dl.alipaydev.com`）。在支付宝沙箱收银台用沙箱买家账号完成 2 笔 ¥9.90 真实扣款，服务端 `alipay.trade.query` 查单 → 生成报告 → 下载 200；再全额退款 → 查单 `TRADE_CLOSED` → 权益回收、下载 403。
- **v2.8 修掉的 2 个缺陷**：④ `queryOrder` 只读 snake_case，而 `alipay-sdk@3.x` 返回 camelCase（`outTradeNo/totalAmount/tradeStatus`）→ 真实付款被判 `AMOUNT_MISMATCH`；抽出 `mapQueryResponse()` 双形状兼容 + 离线断言。⑤ `reconcile()` 对已交付订单短路，未配异步通知时「事后退款」永远发现不了 → 改为已交付照常查单，`TRADE_CLOSED` 即回收权益（只收不放）。
- **v2.7 历史进展**：用户回复【仅使用服务】（已持久登记，`CONVERSATION_CONSENT=DENIED`），官方 Skill 按 `--vid '3a8fe7cb'` 重装恢复后，完整接入流程跑通到**产品开通阶段**：项目/框架解析 → 环境检查 → 沙箱准备 → 开发方案送达 → 代码开发 → 定向工程检查 → `integration.checklist.result` → `full-process-handoff`。**未执行任何签约、授权、应用提审、真实交易写操作。**
- **官方验收结论**：`AI 网页应用收款代码开发校验：部分通过`。无代码 / 安全阻断缺口（`blockingDefectState=NONE`）。原「沙箱 `CREATE_PENDING`」已在 v2.8 消除（沙箱创建 + 真实付款成功）。
- **v2.8 真实沙箱实测**：支付宝沙箱收银台 2 笔真实扣款 + 1 笔全额退款，`/return`、`/result` 四态（已解锁 / 已退款 / 未付款可重查 / 订单详情）全部在真实收银台链路下验证，截图存 `docs/evidence/real-*.png`。**仍是沙箱环境，不等于生产就绪**。
- **v2.7 本地实测（历史）**：`/return` 与 `/result` 已在真实浏览器跑通（免费层 → 付费弹层 → 下单 → 回跳核验 → 解锁下载 → 订单详情 → 退款回收）。
- **v2.7 修掉的 3 个缺陷**：① 已交付订单收到后续异常通知会被改判 `AMOUNT_MISMATCH`/`CANCELLED` 从而使买家丢报告 → 交付后锁定权益、仅退款回收；② `web/result.html` 是早期并行实现，接口与字段和当前服务端全不符（真实环境必然 404）→ 按当前契约重写；③ 主动查单兜底无页面调用 + 查单异常被误标 `EXPIRED` → 服务端改 `PENDING_UNCERTAIN` 并加限流，前端加自动查单与「重新查单核验」按钮。
- **v2.10 进展（应用上线 + 生产落地件）**：用户提供 RSA2 应用公钥 → `app key` 出公钥确认页（用户扫码）→ `app verify-key-and-audit` 校验通过、导出支付宝公钥到 `~/.config/2021007129688064-alipayPublicKey.keytext`（393B 纯 base64）、`APPLICATION_AUDIT_RESULT=SUBMITTED` → `app list` 变 **`ON_LINE`**；官方 `onboarding-message application-result` / `closeout` 已按原文送达并收口（run 已关闭，不再重复调用）。新增 `scripts/make-prod-env.js`（PEM→单行 base64、10 键 `.env.production`、0600、校验密钥配对）、`scripts/sigcheck.js`（用真实网关实现生成支付表单并本地验签，PKCS#1/PKCS#8 双通）、`preflight.js` 支持 `--env` 且 PKCS#8 由 FAIL 改 PASS；网关 `makeSdk()` 按 DER 结构自动设 `keyType='PKCS8'`。联跑 `preflight --env .env.production` → `READY · 16 pass, 2 warn, 0 fail`。
- **v2.11 进展（公网现状核查；结论已被 v2.12 推翻）**：当晚逐项探测 `https://career-map-production.up.railway.app` 发现线上是 **v2.5 时代旧构建**（`/api/health` 返回 `payment_ready:false` 且缺 `AIPAY_*` 变量名、`/api/config` `/api/order/create` `/api/order/status` 均 404 `{"message":"接口不存在"}`、`/product` `/return` `/result` 全 404、`#confirm` 是空实现）。免费层查词与结果页正常，但支付按钮点不通。为此新增 **`deploy/railway.md`**（新旧构建对照表 / `railway up` 重部署 / 10 个生产变量 / 部署后六项自检 / 外部依赖 / 回滚 / 安全边界），并补 3 张公网证据截图。
- **当前剩余阻塞（均为人类动作，无代码阻塞）**：① **把 v2.13 重新部署到 Railway**（线上仍是 v2.12 构建：价格 9.9、免费层未分层、`/unlock` 与 `/api/lookup` 不存在）；② **12/6 前完成生产首笔真实付费 ¥0.49**（站点查词 → 免费层 → 解锁 → 确认支付 → 扫码/登录）；③ **重新部署后读一次 `POST /api/order/reconcile` 的 `detail`**，确认 `alipay.trade.query` 失败的真实 sub_code（签约未生效 / 接口权限 / 密钥对不匹配）；③ 签约审核生效（若提示补全收款信息去 https://b.alipay.com/page/ar-center/ar-manage ）。**应用公钥已交付，不再需要人类提供任何密钥材料。**
- **本轮代码修复**（按官方契约与 checklist）：
  - 退款 / 退款查询补齐必填 `out_request_no`，并区分 `fund_change=Y` 与需用同一编号查退款查询；
  - 订单与通知事件改为**文件持久化**（`runtime/orders.json`，0600、原子写、已 gitignore），服务重启不丢单、跨进程幂等；
  - 新增「退款后重复回调 / 延迟查单不得复活权益」防护；
  - 配置加载边界支持官方 `项目根/.alipay-sandbox.json`（`appIds[0]` → `appId` / `alipayPublicKey` / `appPrivatePkcsKey`；网关按 DER 结构自动选 PKCS#1/PKCS#8），环境变量整组优先，密钥不转换、不写日志、不进仓库；
  - `.env.example` 统一为主入口变量集，避免与工作区并存的另一套实现混淆。
- **SDK 版本校正**：`alipay-sdk@3.6.2` 实际导出为构造函数本身（`.default`），验签 API 是 `checkNotifySign`（无 `checkNotifySignV2`），`pageExec(method, params)` 的 POST 由 `params.method='POST'` 指定，`exec()` 返回 Promise；代码按真实 API 落地并兼容新版，未手写 RSA 验签。
- 未注入凭据时：`isReady()=false` → `/api/config` `paymentReady=false` → `/api/order/create` 返回 503，前端不模拟收银台、不伪造发货。
- **v2.13 免费/付费分层（服务端硬边界）**：`POST /api/lookup` 只返回免费投影（相近在哪 / 转过去要补 / 地域提示 + `chain_hint.locked`），**不含 chain / ai / provinces**；`GET /api/unlock` 校验 `DELIVERED + token` 严格匹配（其余 403）；`GET /api/graph` 已删除、`/data/` 只白名单 `china_provinces.json`，`/data/career_graph.json` 返回 **404**。前端拿到的是「锁着的标题 + 跳数」，没有可解密的副本。
- **v2.13 分省地图**：`server/geo.js` 按 `career_graph.json nodes[].region_hint` 聚合 34 个省级单位（长三角/珠三角/密集省份/通用四类规则），`heat` 归一 0–100；`data/china_provinces.json` 是 DataV.GeoAtlas 的纯几何（34 省 path、261 KB，`scripts/build-china-map.js` 可确定性重建）；`web/unlock.html` 用 `<svg>` 按热度着色，页面明写「相关岗位数=图谱标注覆盖度，不是在招岗位数」。
- **v2.13 修掉回跳认领失败**：`returnUrl` 是 `localhost`，联调页面在 `127.0.0.1`，sessionStorage 按源隔离 → 回跳页读不到订单号，显示「未找到本会话的订单」。现在 `/return` 允许用回跳地址的 `out_trade_no` **仅作查询**（`trade_status`/`sign`/`total_amount` 不采信），404 时给明确提示。
- 逻辑自测 `npm run selftest` **20/20 通过**（含持久化恢复、退款防复活、交付后不回收权益、查单异常不误标超时、响应字段双形状映射、已交付查单发现退款才回收），明确标注 **MOCK，非支付宝沙箱真实订单、非真实付款、不冒充赛事真实自测**；官方 `project-check` 也已取得真实通过退出状态。
- 本地生产参数验收模式：本轮暂不发起公网异步通知，由服务端主动查单兜底；**这不是生产最终配置，不能据此宣称生产就绪**。
- v2.1–v2.3 修正：专业链路错配、前后端两套数据、分地区占位数字、编码/暴露度假结论、专业岗位反查重与跨链错位、6 个叶子职业侧子图、链与岗位一致性、iot 暴露度待补录行（详见 `docs/接入记录.md`）。

## 赛道与接入的 AI 付产品
- 赛道：Vibe Pay 主赛道 / **AI 网页应用收款**（`webpay`）。
- 签约参数：`productType=webpay`、`salesCode=I1080300001000041203`、`appType=PC_WEB`；权限 `app:all`、`fast_instant_trade_pay:write`。
- 下单接口固定 `alipay.trade.page.pay`，PC 网页与手机 H5 同一接口。
- **参数、签名方式、通知规则一律以控制台当前版本官方文档为准**；本仓库不含任何密钥明文，不抄第三方博客旧参数。

## 报名账号一致性（需人类确认并签字）
- [ ] 报名支付宝账号 == 接入 AI 付的账号（同一主体）
- [ ] 已通过平台安全审核后才公开展示
- [ ] 私钥/应用密钥仅走环境变量或密钥管理，仓库无明文

## 演示账号
- 沙箱 APP 测试账号、买家账号：待人类在控制台创建后填入 `docs/沙箱上线检查单.md`（不入库）。
- 演示输入：`操机` / `会计学` / `物联网工程` / `工业互联网工程` / `计算机应用技术` / `电气自动化技术` / `平面设计` / `客服`。

## 本地运行
```bash
cd /app
npm install                 # alipay-sdk
npm start                   # = node server/server.js，默认 8080
npm run selftest            # MOCK 逻辑自测 17 条
node scripts/preflight.js   # 上线前自检：凭据 / 密钥结构 / HTTPS / 端口（--strict 当门禁，可用 --env 指定 env 文件）
# 生产落地三连（部署前在目标机执行，密钥不进仓库、不打印）：
node scripts/make-prod-env.js --app-id 2021007129688064 \
  --private-key /path/app_private_key.pem \
  --alipay-public-key ~/.config/2021007129688064-alipayPublicKey.keytext \
  --seller-id 2088042238933691 --base-url https://你的域名
node scripts/sigcheck.js --env .env.production
node scripts/preflight.js --env .env.production --strict
# 交付包（确定性构建 / 校验）：
node scripts/package.js --out ../专业就业地图_完整交付包.zip
node scripts/package.js --check ../专业就业地图_完整交付包.zip
# 浏览器打开 http://localhost:8080/
#   /          免费层查询 + 付费解锁
#   /return    支付同步回跳（中性页，不信任 URL 参数）
#   /result    订单详情 / 报告下载（只读本会话订单号）
```
- `GET /api/config` → `{paymentReady, price:9.9, configSummary}`，**不输出任何密钥值**。
- 纯静态查看可用 `python3 -m http.server 8080` 后打开 `/web/`，但此时无 API、收款通道关闭。
- 前端从 `/data/*.json` 与 `/server/graph.js` 读取**唯一数据源**，不内置词表/链路副本；`file://` 直开会被拒绝。

## 目录
```
/app
  package.json         # alipay-sdk 依赖 + start/selftest 脚本
  /data   静态预置数据集（无爬虫、无实时抓取）
    build_graph.py     # 唯一图谱生成器
  /scripts preflight.js        # 零依赖上线自检（只读，不改环境，支持 --env）
           make-prod-env.js    # PEM → 单行 base64，生成 .env.production（校验密钥配对，0600）
           sigcheck.js         # 用真实网关实现生成支付表单并本地验签（抓 PKCS#1/PKCS#8 判错）
           package.js          # 交付包构建：确定性 zip + UTF-8 .sha256 + 逐文件 manifest + --check 校验
  /deploy  nginx.conf.example · career-map.service · railway.md（Railway 重部署 + 变量 + 自检）
  Dockerfile / .dockerignore
  /server graph.js         # UMD 纯函数：id 直连子图 + 降级渲染 + renderRiskLine
          report.js        # 5 板块报告结构化纯函数（paidVerified 才可调）
          report_render.js # 报告 HTML 渲染（转义、三口径分开、免责齐全）
          orders.js        # 订单状态机 / 幂等 / 主动查单 / 退款回收 / 下载鉴权 / 脱敏日志
          gateway_adapter.js      # 网关契约（无任何具体参数）
          alipay_gateway_impl.js  # ★ 官方网页收款实现：下单/验签通知/查单/退款/关单/退款查询
          mock_gateway.js  # 仅本地逻辑自测，不接资金
          selftest.js      # 17 条 MOCK 逻辑自测
          server.js        # Node 原生 HTTP：静态 + 订单/通知/查单/退款/下载 API
          payment_contract.md
# 注：工作区并存的另一套并行实现（index.js / order.js / store.js / config.js /
#     gateway.js / report_file.js）保留在本地，不纳入交付包；主入口固定为 server/server.js。
  /web    index.html（双入口 + #intro 引导卡 + ?q= 预填 + 横向滑动进阶卡片 + 收银台表单提交 + 已解锁/已退款轮询）
          product.html（商品页：免费层已给的 + ¥0.49 解锁的付费内容 + 适合谁 + 交付说明；路由 /product）
unlock.html（付费内容页：进阶 rail + AI 表 + 34 省 SVG 热度地图 + 建议 + 报告下载；路由 /unlock，需 DELIVERED + token）
          return.html（同步回跳中性页，不信任 URL 参数；自动查单 + 可重查）
          result.html（订单详情 / 下载；自动查单 + 可重查）
  railway.json / Procfile  # 平台部署配置（Dockerfile + `node server/server.js` + healthcheck `/api/health`）
  /reports 运行时生成（付款核验通过后落盘；本包为空，不伪造报告）
  /docs   接入记录 / 检查单 / 90 秒演示脚本 / 支付开通引导 / evidence 截图（24 张：真实沙箱付款退款、签约三图、授权两图、应用公钥确认页、公网首页/结果页/支付被拦三张、生产收银台待付款）
```

## 图谱数据扩展方法
1. 编辑 `data/build_graph.py` 的 `CHAINS` / `SIMILAR_RINGS` / `GROUPS` / `EXTRA_OCC_NODES` / `LEAF_BRIDGES` / `MAJOR_OCC`，或编辑 `data/majors.json` / `occupations.json` / `ai_exposure.csv`。
2. **新增专业对口岗位必须两处同步**：`majors.json` 的 `to_occupations` 加 `{name, node}`，`build_graph.py` 的 `MAJOR_OCC` 加同序 `(name, node_id)`；新节点加进 `EXTRA_OCC_NODES` 并标 `chain_scope`。
3. **新增专业出口叶子必须补 `LEAF_BRIDGES`**：`leaf_similar` + `leaf_bridge`，否则点进去没有职业子图。脚本断言每个叶子 ≥2 跳且有 future 标签。
4. 运行 `python3 data/build_graph.py`。硬校验：节点 ≥ 60、边 ≥ 120、完整链 ≥ 3、同一专业 3 个 node 互不相同、不得挂其它链 hop 末端、岗位归属 `default_chain`、6 个叶子子图完整。当前 5 条链 / 98 节点 / 259 边。
5. 新增数据必须带 `source` / `year` / `口径`；`code` 未收录保持 `null`，禁止填占位假码。

## 四类待补录（12/4 前；补录前一律降级，不阻塞上线）
| 项 | 当前状态 | 降级展示 |
|---|---|---|
| 分地区存续企业数 | 未提供 | 板块 b)「分地区数据未提供」，不展示占位数字 |
| 大典 / SOC 编码 | 全部待补录 | 板块 a)「编码待补录」 |
| 其余节点暴露度数值 | 仅 9 行有来源 | 板块 d)「未纳入统计口径」+ 定性趋势 |
| iot 链 4 节点暴露度 | 已铺 `node_id` 待补录行，数值留空 | 「未纳入统计口径」+ WEF / O*NET 定性趋势，**严禁自算填充** |

三个数量口径严格分开渲染：**存续企业数 / 岗位种类数 / 在招职位数**；**免费层与演示禁止对兜底节点、iot 链念具体数值**（统一调 `renderRiskLine`）。

## 免责（全站统一）
- 替代风险：「基于公开研究的暴露度评分，非岗位消失预测」
- 进阶路径：「常见成长路径示例，非晋升承诺；实际路径受地区产业与企业影响」

## 赛事细则待人类核实（本包不写死为事实）
1. **12/26 线下决赛路演**：多家公开报道确认 12/26 线下决赛/路演（凤凰网科技 https://tech.ifeng.com/c/8xUBuTuT3nR 、腾讯新闻 https://news.qq.com/rain/a/20261024A09QPF00 、百度百科 https://baike.baidu.com/item/PAYATHON%202026/69559452 ），**「10 分钟」时长未查到**，需回细则核实。
2. **影响力榜单权重（评论 50% / 点赞 30% / 浏览 20%）**：公开检索未命中依据，不写死；若确认再优先引导**真实**评论，严禁刷量刷单。
3. 不改变硬约束：12/4 前 MVP、12/6 前首笔真实付费、12/9 23:59:59 前提交、评审期 12/10–12/26 公网可访问。

## 重新部署步骤（含支付开通，逐步照做）
1. 采集偏好已登记为【仅使用服务】，无需再回。**已完成**：登录授权 `AUTH_SUCCESS`、MCC `A0003_B0112`（在线工具）、沙箱真实创建 + 2 笔付款 + 1 笔退款。
2. ~~签约要 3 张公网截图~~ **已完成（v2.9）**：用本机真实页面截首页 / 商品页 / 支付宝沙箱收银台待付款页并上传，`sign` 返回 `SIGN_APPLY_STATUS=SUBMITTED`，复查 `SIGN_STATUS=SIGN_SUBMITTED`（待支付宝审核生效）。
3. ~~应用公钥 → 提审上线~~ **已完成（v2.10）**：用户提供应用公钥 → 公钥确认页扫码 → `app verify-key-and-audit` 提审成功 → `app list` 状态 **`ON_LINE`（已上线且配置完整）**；支付宝公钥已导出到 `~/.config/2021007129688064-alipayPublicKey.keytext`。**应用公钥只配在支付宝侧，应用私钥始终在你自己手里**（Agent 从未接触）。当前只剩「签约审核生效」这一外部等待项。
4. 部署公网 HTTPS，设置环境变量（沙箱/线上两套，互不复用；详见 `.env.example`）。**必须设 `PUBLIC_BASE_URL`**，否则 `return_url` 停留在本地默认地址。沙箱也可由官方 `项目根/.alipay-sandbox.json` 自动加载。服务端**不读 `.env` 文件**，需由 systemd `EnvironmentFile=`、`docker --env-file` 或 shell `export` 注入（见 `deploy/`）。
5. `npm install` → `node scripts/make-prod-env.js …`（生成 `.env.production`）→ `node scripts/sigcheck.js --env .env.production`（必须 `SIGCHECK: OK`，这一步能抓到私钥格式/换行污染）→ `node scripts/preflight.js --env .env.production --strict`（必须 `READY`，退出码 0；**注意**：在项目根直接跑会读到 `.alipay-sandbox.json` 而以**生产口径**报 `NOT READY`，属预期，不要据此判断沙箱不可用）→ `npm start`；再用 `GET /api/config` 确认 `paymentReady=true`、`missing=[]`、`returnUrlSource` 不是「本地默认」。容器部署可用 `docker build -t career-map . && docker run --env-file .env -p 8080:8080 career-map`；VM 部署用 `deploy/nginx.conf.example` + `deploy/career-map.service`。
6. ~~跑沙箱一笔~~ **已完成（v2.8，2 笔付款 + 1 笔退款）**；~~截 3 张图完成签约~~ **已完成（v2.9，签约已提交）**；~~应用公钥 → 提审上线~~ **已完成（v2.10，应用 `ON_LINE`）**；剩余：**重部署带 `detail` 的 v2.12 → 真实 ¥9.9 小额自测并读 `reconcile.detail` 定位生产查单失败 → 等签约生效 → 12/6 前首笔真实有效付费**。
7. 评审期保持公网可访问，12/9 23:59:59 前提交。

## 时间节点（日期基准 2026-12-01）
- P0 12/1–12/3：静态数据 + 免费层 ✅
- P1 12/4 前：H5 + 收款代码 ✅ 本地就绪；沙箱全链路 ✅ **已真实跑通（2 笔付款 + 1 笔退款）**；签约 ✅ **已提交（v2.9）**；应用 ✅ **已上线 `ON_LINE`（v2.10）**；公网 ✅ **已部署当前构建（v2.12 复核）**；剩签约生效与生产查单失败定位
- P2 12/5 前：切线上 + 真实小额自测 + 4 条异常路径
- P3 12/6 前：可分发链接 + 90 秒演示脚本 + 首笔真实付费
- P4 12/7–12/9：参评材料、检查单、提交清单

## 明确禁止
不写招聘平台爬虫 / 不采集个人信息 / 不刷单刷量 / 不把企业数当岗位数 / 不写保证晋升承诺 / 不把占位数字、假编码、自算评分当真实结论 / 不以前端成功页或同步回跳作为发货依据 / 不把 MOCK 自测冒充真实付款 / 不生成或处理生产私钥 / 不因数据不全阻塞上线（图谱与数据可降级，支付闭环不可降级）。
