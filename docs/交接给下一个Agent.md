# 交接给下一个 Agent · 专业就业地图（PAYATHON 2026）

> 这份文件是自包含交接说明。把它和工程目录 `/data/workspace`（或同目录最新工程 zip 包）一起交给下一个 Agent 即可，不需要依赖本会话历史。
> 生成时间：2026-12-01。请用中文继续与用户对话。

---

## 1. 一句话现状

**P0 全部完成 + P1 收款代码已按官方完整接入流程核验，结论「部分通过」；v2.13 起价格 ¥0.49、免费层只给相近职业/对口岗位、进阶路径 + AI 替代率 + 分省地图全部由服务端在付款核验后下发（`/api/unlock`）；公网 `career-map-production.up.railway.app` 仍是 v2.12 构建（价格 9.9、未分层），**生产收银台可打开、生产签名被接受**，但生产 `alipay.trade.query` 失败（`source=query_failed`），真实有效付款 0 笔。**
当前阻塞：**把 v2.13 重新部署到公网**（否则线上仍是 9.9 元、未分层、没有 `/api/lookup` 与 `/unlock`）+ **生产查单失败待定位**（v2.12 已补 `detail`，重部署后读错误码）+ **12/6 前首笔真实付费 ¥0.49**。MCC / 授权 / 签约提交 / 应用上线 / 公网部署 / 凭据注入均已完成，无代码侧阻断。

---

## 2. 项目是什么 / 不可协商的硬约束

- 赛事：PAYATHON 2026，Vibe Pay 主赛道，接入产品固定为 **AI 网页应用收款（`webpay`）**，不是「移动智能体支付 / 办公智能体支付 / 新终端智能体支付」。PC 网页 + 手机 H5 同一套 `alipay.trade.page.pay`。
- 产品：单输入框双入口的「专业就业地图」。输专业（如 `物联网工程`）走对口岗位链路；输职业（如 `操机`）走相近职业 + 进阶链路。免费层 3 个相近职业/对口岗位（相近在哪 / 转过去要补 / 地域提示），¥0.49 解锁进阶路径 + AI 替代率 + 34 省热度地图 + 报告（服务端 gating）。
- 差异化：专业 × 地区产业分布 × AI 替代风险 × 职业进阶路径，不做简历岗位匹配。
- 验收唯一标准：跑通「发现 → 免费试用 → 明确价格与确认 → 支付 → 服务端核验 → 可下载报告 → 重复/超时/退款正确处理」。
- 报名支付宝账号 **必须 ==** 接入 AI 付的账号；**先过平台安全审核再公开展示**。
- 时间：12/4 前 MVP 上线；12/6 前第一笔**真实有效付费**；12/9 23:59:59 前提交；12/10–12/26 评审期公网可访问。

**全程禁止**：招聘平台爬虫 / 绕反爬 / 采集个人信息；刷单、刷量、伪造互动、自买自卖；把「企业数」当「岗位数」；写「保证晋升 / 一定转岗成功」；因数据不全阻塞 12/4 上线；**支付闭环不可降级**；Agent 代跑资金、代登账号、伪造订单 / 日志 / 报告 / 付款成功。

---

## 3. 已经做完的事（不要重复做）

### 工程与数据
- 目录：工程根目录（`package.json` 所在处），主入口 **`npm start` → `node server/server.js`**；自测 **`npm run selftest`**（**20/20** 通过，MOCK 逻辑层，非真实订单）；上线自检 **`node scripts/preflight.js --strict`**。
- v2.13 改造（用户 m02737）：价格 9.9 → **0.49**；新增 `server/lookup.js`（`freeLookup`/`premiumLookup`）、`server/geo.js`（34 省图谱口径热度）、`data/china_provinces.json`（34 省 SVG 几何，261 KB，`scripts/build-china-map.js` 确定性重建）、`web/unlock.html`；`POST /api/lookup` 只下发免费投影，`GET /api/unlock` 需 `DELIVERED + token`；删除 `/api/graph`、`/data/career_graph.json` 已 404；`/return` 允许用回跳地址订单号**仅作查询**（修 127.0.0.1 vs localhost 的 sessionStorage 跨源丢失）。沙箱真实付 ¥0.49（`PMMX9XARXD70575689`）已解锁并渲染 34 省 SVG。
- v2.8 真实沙箱实测（关键，勿重做）：`sandbox ensure` 已真实创建沙箱应用（`.alipay-sandbox.json`，网关 `openapi-sandbox.dl.alipaydev.com`），在支付宝沙箱收银台用沙箱买家账号完成 **2 笔 ¥9.90 真实扣款**（`PMMX6AI1GS9702C05C`、`PMMX6AL6MW34466C9F`），服务端 `alipay.trade.query` 查单 → 生成报告 → 下载 200；再全额退款（`fundChange=Y`）→ 查单 `TRADE_CLOSED` → 权益回收、原链接 403、报告文件删除、`/result` 显示「已退款」。证据：`docs/evidence/real-*`。
- v2.8 修的 2 个缺陷：`queryOrder` 只读 snake_case 而 SDK 返回 camelCase（真实付款被判 `AMOUNT_MISMATCH`）→ `mapQueryResponse()` 双形状兼容；`reconcile()` 对已交付订单短路导致「事后退款」永远发现不了 → 已交付也照常查单，`TRADE_CLOSED` 即回收。
- v2.7 本地实测（真实浏览器 + MOCK 网关）：免费层 → 付费弹层 → 下单 → 回跳核验 → 解锁下载 → 订单详情 → 退款回收全链路通过；**无异步通知时靠 `alipay.trade.query` 主动查单解锁**（网关验签一律失败、`notifyEvents=0`，事件来源为 `query`）；未付款路径 `EXPIRED` 且可点「重新查单核验」。截图见 `docs/evidence/`。
- v2.7 修的 3 个缺陷：交付后异常通知不得回收权益（原先会丢报告）；`web/result.html` 按当前契约重写（原实现接口/字段全错）；查单异常不再误标 `EXPIRED`（改 `PENDING_UNCERTAIN` + 3 秒限流）。
- 图谱静态数据：98 节点 / 259 边 / 5 条完整 3–4 跳进阶链；必做链「操机 → 数控编程 → 工艺 → 智能制造」可点；另有会计、客服、平面设计、物联网等链。
- 前后端已统一为一份数据源（`data/*.json` + `server/graph.js` 纯函数），前端无内联副本。
- v2.1–v2.3 已修：专业链路硬编码错配、专业岗位反查重与跨链错位、分地区占位数字、假编码 / 公式拍的暴露度、6 个专业出口叶子无职业子图、链与岗位一致性硬断言、iot 暴露度待补录行。
- 三个数量口径严格分开；兜底节点只输出定性趋势、**不念具体数值**；「非岗位消失预测」「非晋升承诺」免责齐全。
- 报告 5 板块生成逻辑就绪，但 `paidVerified=false` 时直接抛错，不落盘、不造假报告。

### 支付能力（本轮按官方当前版本资料核验）
- 下单、异步通知验签 + appId/商家/业务单号/金额/交易状态五项核对 + `success` 回写、`alipay.trade.query` 主动查单、幂等、退款回收权益、下载鉴权、脱敏日志，全部实现。
- 本轮新增修复：
  1. 退款 / 退款查询补齐必填 `out_request_no`，区分 `fund_change=Y` 与需用同一编号查退款查询，重试不换号；
  2. 订单与通知事件改为**文件持久化**（`runtime/orders.json`，0600、原子写），服务重启不丢单、跨进程幂等；
  3. 「退款后重复回调 / 延迟查单不得复活权益」防护；
  4. 配置加载边界支持项目根 `.alipay-sandbox.json` 自动映射（Node.js 只用 PKCS#1 私钥），环境变量整组优先，密钥不转换、不写日志、不进仓库。
- 未注入凭据时：`/api/config` → `paymentReady=false`，`/api/order/create` → 503，前端不模拟收银台、不伪造发货。
- 回跳 `/return` 为中性状态页，不信任 URL 参数、不作发货依据。

### 官方流程进度
- 采集偏好：**用户已选「仅使用服务」并持久登记**，后续**不要再弹采集确认**、不采集会话正文。
- 官方接入包已按用户给的 `--vid '3a8fe7cb'` 安装成功；完整接入流程已跑到**产品开通阶段**：项目/框架解析 → 环境检查 → 沙箱准备 → 方案与服务声明送达 → 代码开发 → 定向工程检查真实通过 → 代码开发校验 → 交接开通。
- 校验结论原文：**「AI 网页应用收款代码开发校验：部分通过」**。
  - ~~沙箱配置待完成~~ → **v2.8 已完成**：沙箱创建 + 收银台真实付款 + 退款回收全部跑通（见上）。
  - 回跳页 UI 与真实收银台：**v2.8 已用支付宝沙箱真实收银台走通**（`/return` 已解锁 / 未付款可重查、`/result` 已解锁 / 已退款，证据 `docs/evidence/` 28 张截图）。
  - ~~签约需 3 张公网截图~~ → **v2.9 已提交**：`alipay-cli` 登录态过期需重新授权（首扫仅 `app:read`，二次扫码才拿到 `app:all,fast_instant_trade_pay:write`）；重签 MCC 上下文凭据后上传 3 张本地真实截图（`docs/evidence/sign-home.png` / `sign-product.png` / `sign-pay.png`），`sign --product webpay` → `SIGN_APPLY_STATUS=SUBMITTED`、`SIGN_APPLY_RESULT=SUCCESS`，复查 `SIGN_STATUS=SIGN_SUBMITTED` + `FLOW:PC_WEB_SIGNED`。MCC = `A0003_B0112`（在线工具）。
  - ~~应用公钥/提审上线阻塞~~ → **v2.10 已闭环**：用户提供 RSA2 应用公钥 → `app key` 出公钥确认页（用户扫码）→ `app verify-key-and-audit` 校验并提审（`APPLICATION_AUDIT_RESULT=SUBMITTED`）→ `app list` 状态 **`ON_LINE`（应用 `2021007129688064`，已上线且配置完整）**；支付宝公钥导出到 `~/.config/2021007129688064-alipayPublicKey.keytext`。应用私钥始终在用户手里。官方 `onboarding-message application-result` / `closeout` 已按原文送达并收口（run 已关闭，**不要重复跑 onboarding 命令**）。
  - 无代码 / 安全阻断缺口。
- **v2.8 已执行**：登录授权（`auth init/open/wait` → `AUTH_SUCCESS`）、MCC 查询与确认、沙箱应用创建、**沙箱真实交易（2 笔付款 + 1 笔退款，不涉真实资金）**。
- **v2.9 已执行**：`alipay-cli` 重新授权（scope 到位）、MCC receipt 重签、三张签约截图上传、**签约提交**（`SIGN_APPLY_STATUS=SUBMITTED`）。
- **v2.10 已执行**：应用公钥配置（`app key` + 用户扫码确认）、`verify-key-and-audit` 提审、应用上线 `ON_LINE`、官方 application-result + closeout 收口；新增 `scripts/make-prod-env.js` / `scripts/sigcheck.js`，`preflight.js` 支持 `--env` 且 PKCS#8 改 PASS，网关按 DER 自动设 `keyType='PKCS8'`。
- **v2.12 已执行**：生产公网复核（当前构建、`/api/config` `paymentReady=true`、静态页与仓库逐字节一致）、生产下单 + 收银台打开（`excashier.alipay.com/...payOrderId=006b5141…`，9.90 元）、查单失败诊断透出、`scripts/package.js` 确定性打包。
- **未执行**：平台安全审核、任何生产资金操作（生产 0 笔付款）。

---

## 4. 当前卡在哪（接手后第一件事）

**v2.12 现状**：MCC 已定 `A0003_B0112`（在线工具）、授权 `AUTH_SUCCESS`、签约已提交（待生效）、应用 `2021007129688064` 已 **`ON_LINE`**、沙箱真实付款/退款已通、**公网已跑当前构建并注入生产凭据**、生产收银台可打开。**剩下三件事**：① 重新部署带 `detail` 的 v2.12，然后看 `POST /api/order/reconcile` 返回的 `detail` 定位 `alipay.trade.query` 失败原因（对照 `deploy/railway.md` 第 6 节）；② 等签约审核生效（若提示补全收款信息去 https://b.alipay.com/page/ar-center/ar-manage ）；③ 12/6 前生产首笔真实有效付费（禁止自买自卖、禁止 Agent 代付）。

（历史，已解除）开通流程曾停在**经营类目澄清**阻塞点，用户回「在线工具」后选定 MCC `A0003_B0112`。

可直接把下面这段原话发给用户（不要改写、不要替用户选）：

> MCC 与经营类目强相关，无法仅从「AI 网页应用收款」确定。
>
> 请补充本次接入的经营内容，例如：
>
> - 电商购物（实物商品销售）
> - 在线工具
> - 软件开发服务
> - 售卖宠物用品
>
> 也可以直接提供你已知的 MCC 二级类目名称或编码。
>
> 通俗地讲，补充经营内容需要您告诉支付宝打算「卖什么」，比如：我的网站是卖宠物用品的。

第二个阻塞：**当前 Agent 环境装不上 `alipay-cli`**（环境检查与一次补试均失败）。MCC 远端查询、登录授权、签约、应用创建、截图上传都依赖它。**不要在不可用环境里反复重试或换近似命令**；明确告诉用户换到「已登录报名账号 + 能安装该工具」的本机环境继续。

**本地生产参数验收模式**：本轮暂不发起公网异步通知，由服务端主动查单兜底。这不是生产最终配置，**不能据此宣称生产就绪**；上线前必须恢复并验证 `notify_url`，或明确继续采用主动查单链路并验证后台重试与未决订单恢复。

---

## 5. 接手后的动作顺序

1. 先读：`README.md`、`docs/接入记录.md`、`docs/支付开通引导.md`、`docs/沙箱上线检查单.md`、`server/payment_contract.md`、`.env.example`。
2. **不要重跑**已完成的开发、方案送达、定向工程检查、校验收口；**不要重复弹采集偏好**；**不要删除 / 整体覆盖既有文件**，只做局部增量修改。工作区里存在早期并存的另一套实现文件，保持主入口 `server/server.js` 这一套，别把两套配置混用。
3. MCC / 授权 / 签约提交（v2.9）、应用公钥配置 / 提审 / 上线 `ON_LINE`（v2.10）均已完成，onboarding run 已收口。**不要再跑 onboarding 命令**（会报 `RUNTIME_ERROR=当前流程已结束`）；如需复查签约状态须先重新 `windows-entry` + start-run。下一步是把服务部署到公网 HTTPS：`make-prod-env.js → sigcheck.js → preflight.js --env --strict`（必须 `READY`）。工具链不可用就如实说明，不绕、不伪造回执。
4. 用户说「**重新创建并配置沙箱**」→ 才继续沙箱配置、配置后置校验、浏览器付款体验；付款方式必须同时说明「沙箱收银台账号登录」与「安卓沙箱支付宝扫码」二选一，且**不能用 curl 拿到的 HTML 表单冒充付款入口或付款成功**。
5. **公网已是当前构建，别再找「旧构建」**（v2.12 已实测 `/api/health` `v2.10`、`/api/config` `paymentReady=true`、静态页逐字节一致）。要做的是：重新部署带 `detail` 的 v2.12（`deploy/railway.md`：`railway login` → `railway link` → `railway up`）→ 自建服务器则 `make-prod-env.js` → `sigcheck.js --env` → `preflight.js --env --strict` 必须 `READY` → 起服务 → 付 1 笔真钱后 `POST /api/order/reconcile` 读 `detail` 定位查单失败。
6. 沙箱一笔 + 4 条异常路径（重复回调 / 取消 / 通知延迟超时 / 金额不一致）+ 退款回收 → 切线上真实 ¥0.49 自测 → 12/6 前首笔**真实用户**付费 → 12/9 23:59:59 前提交。
7. 补四类真实数据：统计局分地区法人单位数、大典 2022 / O\*NET SOC 编码、其余节点暴露度来源、iot 链 4 行数值。**补不齐就保持降级**（板块 b「分地区数据未提供」、编码「待补录」、兜底「未纳入统计口径」），严禁填占位数字或自算评分。

---

## 6. 关键文件地图

| 文件 | 作用 |
|---|---|
| `server/server.js` | 主入口：路由、下单、通知、查单、退款、下载鉴权 |
| `server/alipay_gateway_impl.js` | 真实网关：下单表单 / 验签 / 查询 / 退款 / 关闭 / 配置加载 |
| `server/orders.js` | 订单状态机、持久化通知事件表、幂等交付、退款回收 |
| `server/graph.js` `server/report.js` | 图谱子图纯函数 / 5 板块报告生成 |
| `data/*.json` `data/*.csv` | 词表、图谱、地区、暴露度、来源口径（随应用发布） |
| `web/index.html` `web/return.html` `web/result.html` | H5 单页 / 同步回跳中性页 / 订单详情页 |
| `scripts/preflight.js` `deploy/` `Dockerfile` | 上线自检 + nginx/systemd/容器三选一部署产物 |
| `scripts/make-prod-env.js` | PEM → 单行 base64，生成 `.env.production`（校验密钥配对、0600、不打印） |
| `scripts/sigcheck.js` | 用真实网关实现生成支付表单并本地验签（抓 PKCS#1/PKCS#8 与换行污染） |
| `web/product.html` | 商品页（免费层已给的 + ¥0.49 解锁的付费内容 + 「适合谁」+ 交付说明），路由 `/product` |
| `web/unlock.html` | 付费内容页（进阶 rail + AI 表 + 34 省 SVG 热度地图 + 建议 + 报告下载），需 `DELIVERED + token` |
| `server/lookup.js` | 免费/付费投影：`freeLookup()`（无 chain/ai/provinces）、`premiumLookup()` |
| `server/geo.js` | 按 `nodes[].region_hint` 聚合 34 省热度（图谱标注口径，非在招岗位数） |
| `.env.example` `.gitignore` | 配置样例（两套隔离）/ 忽略规则 |
| `docs/接入记录.md` | 全部修正与官方流程进度 |
| `docs/支付开通引导.md` | 开通步骤、3 张截图、当前阻塞与下一步 |
| `docs/沙箱上线检查单.md` | 逐条验收清单 |
| `docs/演示脚本90秒.md` | 演示必含「操机 → 相近职业 → 数控编程 / 工艺 / 智能制造」 |

配置边界：私钥只走环境变量或项目根沙箱配置；`.gitignore` 已含 `/.alipay-sandbox.json`、`runtime/`、`reports/*.html`；仓库无明文私钥。日志不含密钥、个人信息、用户查询词。

---

## 7. 验收 Checklist 当前状态

- ✅ 单输入框双入口；`物联网工程` 走对口、`操机` 走相近+进阶，模糊输入有归一提示
- ✅ 免费层 3 结果 + 1 条进阶钩子，移动端 3 屏内跑完
- ✅ 进阶链横向卡片可点，含「操机 → 数控编程 → 工艺 → 智能制造」，末端未来方向标签
- ✅ 点相近职业切换起点并重算链路
- ✅ 价格 ¥0.49 明示（`/api/config` 下发）+ 支付前确认；不以前端成功页发货；付费内容由 `/api/unlock` 服务端校验后下发
- ✅ 三口径分开；两条免责齐全；README 六项齐全；沙箱/线上配置隔离、无明文私钥
- ✅ 重复回调 / 取消 / 超时 / 退款：20/20 MOCK 逻辑自测通过（含持久化恢复、退款防复活、交付后锁定、查单异常未决、响应双形状映射、已交付查单发现退款才回收）
- ✅ 付款后即时下载 5 板块报告：沙箱真实付款 → 查单核验 → 生成 5 板块报告 → 下载 200 → 退款后 403
- 🟡 4 条异常路径：沙箱已覆盖退款回收，线上待跑
- ✅ 公网已跑当前构建（v2.12：`/api/health` `v2.10`、`/api/config` `paymentReady=true`、`/product` `/return` `/result` 200、静态页与仓库逐字节一致）
- ❌ 生产 `alipay.trade.query` 失败（`reconcile` → `PENDING_UNCERTAIN` / `query_failed`）；v2.12 已补 `detail`，重部署后读错误码
- ⬜ 至少一笔真实有效付款 / 评审期 12/10–12/26 可访问

**任何 ⬜ / 🟡 项，在没拿到真实验证据前，一律不得改写成 ✅，不得输出「沙箱测试通过」「生产就绪」「已完成付款」。**

---

## 8. 仍需人类本人完成的 3 件事（Agent 不代跑）

1. ~~回经营内容 / MCC、登录授权、签约、上传应用公钥~~ **均已完成（v2.8–v2.10，应用 `2021007129688064` 已 `ON_LINE`）**；只剩：盯签约审核生效（若提示补全收款信息去 https://b.alipay.com/page/ar-center/ar-manage ）、等平台安全审核。
2. 重部署 v2.13 → 用真实账号付 1 笔 ¥0.49 → `POST /api/order/reconcile` 读 `detail` 定位生产查单失败 → 修好后确认「已解锁 + 报告可下载」，**12/6 前产出首笔真实有效付费**（真实用户、真实资金、非自买自卖）。
3. 用 90 秒脚本拉真实用户体验，确认评审期可访问，**12/9 23:59:59 前**提交；回主办方细则核实「12/26 是否有线下 10 分钟路演」「影响力榜单评论 50% / 点赞 30% / 浏览 20%」两条（公开检索无依据，别写死，若确认只引导真实评论，不刷量）。
