# 支付服务端契约（待控制台当前版本官方文档填充实现）

> 本文件**只定义业务契约**。参数名、签名方式、通知规则、查询接口一律以控制台当前版本官方文档为准，
> 由 `npx -y @alipay/alipay-aipay@latest install` 后的 Agent 对话式接入生成集成代码。
> 禁止抄第三方博客旧参数，禁止把浏览器跳转成功页或前端状态作为发货依据。

## 数据源唯一性（P1 硬约束）
- 前端 H5 与服务端**共用** `data/career_graph.json` + `data/majors.json` + `data/occupations.json` + `server/graph.js`。
- 禁止在前端内联任何专业词表 / 职业词表 / 进阶链副本；`web/index.html` 通过 `fetch` 读取唯一数据源。
- 专业链路必须按 `majors.json` 的 `default_chain` 取，禁止硬编码复用 `ch_cnc`。
- **专业对口岗位按 `to_occupations[].node` 的节点 id 直连**，禁止用中文名包含匹配反查（跨链近名节点会错位/重复）；报告板块 a) 输出 `node_id`，板块 d) 按 `node_id` 精确取节点。
- **链与岗位一致性**：专业的 3 个对口岗位节点必须归属 `default_chain`（在该链 hop_ids / ring 内，或 `chain_scope` 同链 / shared）；生成器已加硬断言，杜绝「专业挂 A 链却绑 B 链环节点」。
- **专业出口叶子必须可点**：6 个叶子节点已补 `leaf_similar` + `leaf_bridge` 边，`querySubgraph(叶子)` 能返回职业侧相近卡片与 2–3 跳进阶链 + future 标签；新增叶子时同步补 `LEAF_BRIDGES`。
- **AI 暴露度绑定**：优先按 `ai_exposure.csv` 的 `node_id` 精确绑定；`ai_exposure` 为空的待补录行不生效，节点保持「未纳入统计口径」，补真实来源数值后重跑生成器自动生效，禁止自算。
- 部署时把 `/data/*.json` 与 `/server/graph.js` 设为只读静态，或由 `/api/graph` 返回同一份 JSON。

## 报告渲染强制降级（由 server/report.js + server/graph.js 保证）
1. 板块 b)：`renderRegionBlock` 未检出「已核验」行 → 整板块显示「分地区数据未提供」，**不得输出任何占位数字**。
2. 板块 a)：`renderCode` 对 `code=null` 节点显示「编码待补录」，**不得输出占位假码**。
3. 板块 d)：`renderAiExposure` 仅对 `ai_status=sourced` 节点显示数值 + 来源；其余显示「未纳入统计口径」+ 定性趋势，**不得把自算评分当研究结论**。
4. **免费层 / 演示 / 报告风险文案统一调 `renderRiskLine`**：未纳入统计口径的节点在代码层面完全不读数值，杜绝「对兜底节点念具体数值」。
5. `degraded[]` 必须写入订单日志（脱敏），便于对账与后续补录。

## 必须实现的 7 条
1. 验签：回调先验签，再核对 appId / 商家 / 业务订单号 / 金额 / 交易状态，五项全部一致才进入发货判定。
2. 主动核验：结果不明确（超时、通知缺失、状态非终态）时调用官方查询能力主动核验，再决定是否发货。
3. 幂等：同一业务订单重复回调只能交付一次权益；以业务订单号 + 状态机做唯一键，先落库再发货。
4. 覆盖路径：正常支付 / 用户取消 / 通知延迟 / 金额不一致 / 重复请求 / 退款后权益回收。
5. 日志脱敏：订单日志不含密钥、不含个人信息；只记业务订单号、状态、金额、时间戳、核验来源、degraded 项。
6. 配置分离：沙箱与线上两套环境变量，互不复用；仓库无明文私钥。
7. 交付：付款核验通过后调用 `report.js buildReport({paidVerified:true})` 生成文件，返回**绑定订单**的下载链接，前端展示「已解锁」；下载需鉴权。

## 订单状态机
```
CREATED → PENDING → VERIFIED → DELIVERED → REFUNDED
                 ↘ PENDING_UNCERTAIN（查单失败，非终态，后续可再查）
                 ↘ CANCELLED / EXPIRED / AMOUNT_MISMATCH / DUPLICATE(不重复发货)
```
- 只有 `VERIFIED → DELIVERED` 触发生成报告，且用数据库唯一约束保证一次。
- `REFUNDED`：回收下载授权、`reports/` 中对应文件置为不可下载，前端「已解锁」回退为「已退款」。
- `AMOUNT_MISMATCH`：不发货、记录告警、保留订单供对账。
- `PENDING_UNCERTAIN`：**只表示「这次没查到」**，绝不等于没付款；订单保持未决，`reconcile()` 可再次查单（`opts.force` 绕过 3 秒限流）。
- **交付后锁定**：状态已是 `DELIVERED` 或 `REFUNDED` 时，非退款通知一律记 `IGNORED_AFTER_DELIVERY` 并返回原交付结果，**不得**因金额异常 / 取消通知回收已交付权益；只有退款通知能进回收分支。
- **主动查单兜底**：`/api/order/reconcile` 由 `/return`、`/result` 页面在轮询 N 次仍未决时自动调用（每单最多 4 次），也可由用户点「重新查单核验」手动触发；服务端 3 秒限流防刷。

## 实现状态（v2.13 · 价格 0.49 + 免费/付费服务端分层 + 分省地图）

**官方验收结论**：`AI 网页应用收款代码开发校验：部分通过`（`blockingDefectState=NONE`）。无代码/安全阻断缺口。**沙箱 `CREATE_PENDING` 已于 v2.8 消除**（`sandbox ensure` 真实创建沙箱应用，沙箱收银台 2 笔真实扣款成功、1 笔全额退款、权益按预期回收）；**签约仍因缺公网 HTTPS 站点截图而阻塞**（MCC 已定 `A0003_B0112`）。不宣称生产就绪。

**v2.8 增补**：
- `queryOrder` 响应映射抽为 `mapQueryResponse()`，camelCase / snake_case 双形状兼容（`alipay-sdk@3.x` 的 `exec` 返回 camelCase：`outTradeNo` / `totalAmount` / `tradeStatus`）；导出 `__mapQueryResponse`、`__normalizeAmountText` 供离线断言。
- `reconcile()` 去掉「已交付即短路」：已交付订单照常查单，`TRADE_CLOSED` ⇒ `revoke()` 回收权益并删除报告文件；`DUPLICATE` 仅在仍有效时返回。
- 沙箱无正式 sellerId 时，`sellerId` 回退 `sandboxAccounts.partner.userId`。
- 自测 **20/20**（v2.13 新增免费层投影、付费鉴权、报告附分省热度三条）。

**v2.13 增补**：
- 价格 `PRICE = 0.49`；金额由 `/api/config` 下发，前端不写死。
- `POST /api/lookup` 只返回免费投影（无 `chain` / `ai` / `provinces`）；`GET /api/unlock` 需订单 `DELIVERED` 且 token 严格匹配，否则 403；`getEntitlement()` 是唯一出口。
- 删除 `GET /api/graph`；`/data/` 只白名单 `china_provinces.json`，`career_graph.json` 返回 404。
- `server/geo.js` 提供图谱标注口径的 34 省热度；报告新增 `b-2)` 分省热度表。
- `/return` 在会话无单号时允许用回跳地址 `out_trade_no` **仅作查询**。

**v2.7 增补**：
- 交付后权益锁定（不再被异常通知回收）；`PENDING_UNCERTAIN` 未决态 + 查单限流/强制重查；`/return`、`/result` 自动查单与手动重查。
- `web/result.html` 按当前契约重写；新增 `/result`、`/result.html` 路由。
- 新增 `scripts/preflight.js` 上线自检与 `Dockerfile` / `deploy/` 部署产物。

**v2.6 增补**：
- 订单与通知事件改为文件持久化（`runtime/orders.json`，0600、原子写、已 gitignore），服务重启不丢单；`npm run selftest` 当时 12/12 通过（v2.8 已扩到 17/17），官方 `project-check` 真实通过。
- 退款 / 退款查询补齐必填 `out_request_no`，区分 `fund_change=Y` 与需用同一编号查退款查询；退款后重复回调 / 主动查单不得复活权益。
- 配置加载边界支持项目根 `.alipay-sandbox.json`（`appIds[0]` → `appId` / `alipayPublicKey` / `appPrivatePkcsKey`，Node.js 仅 PKCS#1），环境变量整组优先；`.env.example` 已统一为主入口变量集。

---
- ✅ 业务层：`orders.js`（状态机 / 验签后五项核对 / 主动查单 / 幂等 / 退款回收 / 下载鉴权 / 脱敏日志）、`report_render.js`（5 板块落盘）、`server.js`（HTTP API）、前端「已解锁 / 已退款」轮询。
- ✅ **官方网关实现已落地**：`server/alipay_gateway_impl.js`（`alipay.trade.page.pay` 下单、通知验签与五项核对、`alipay.trade.query` 主动查单、关闭/退款/退款查询、退款通知）。凭据全走环境变量，仓库无明文密钥。
- ✅ 已按项目实际 `alipay-sdk@3.6.2` 的真实 API 落地：`checkNotifySign`、`pageExec(method, params)`（`params.method='POST'`）、`exec()` Promise；未手写 RSA 验签。
- ✅ `gateway_adapter.js` 定义 4 个契约方法；`mock_gateway.js` + `selftest.js` 完成 **20/20** 条 MOCK 逻辑自测（非真实订单、不冒充赛事自测）；另有真实沙箱付款/退款端到端实测记录见 `专业就业地图_完整交付报告.md` v2.8。
- ✅ 同步回跳 `GET /return`：中性状态页；优先用会话内单号轮询，会话丢失时允许用回跳地址 `out_trade_no` 仅作查询（`sign`/`trade_status`/`total_amount` 不采信），不作发货依据；自动查单 + 手动重查。
- ✅ `/result`：订单详情与下载（只读会话内单号），四态渲染已实测。
- ✅ 沙箱凭据已由 `sandbox ensure` 落盘到项目根 `.alipay-sandbox.json`（已 gitignore，仓库无明文）。
- ⬜ 线上凭据、`PUBLIC_BASE_URL`、`ALIPAY_NOTIFY_URL`、公网部署：由人类经环境变量注入。
- ⬜ 商家签约、应用公钥、安全审核：见 `docs/支付开通引导.md`，Agent 不代办。
- ⬜ `reports/`：无真实付款，运行时目录为空，不伪造报告。
- ⬜ 真实 ¥0.49 自测与首笔真实有效付费：禁止自买自卖、禁止刷单刷量。
