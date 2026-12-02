#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 career_graph.json。

唯一数据源约定（避免前端/服务端词表漂移）：
  - 专业与 default_chain / to_occupations[].node 读 majors.json（按 id 直连，禁止中文名包含匹配）
  - 职业与 chain / node 读 occupations.json（仅用于断言校验）
  - AI 暴露度数值读 ai_exposure.csv：优先按 node_id 精确绑定，兼容按职业名映射；
    ai_exposure 为空的「待补录行」一律不生效，节点保持『未纳入统计口径』
  - 链、相近环绕、语义化兜底相近组、专业出口叶子的职业侧桥接在本文件定义
编辑 CHAINS / SIMILAR_RINGS / GROUPS / EXTRA_OCC_NODES / LEAF_BRIDGES / MAJOR_OCC 后重跑即可扩展图谱。
"""
import csv, json, os

BASE = os.path.dirname(os.path.abspath(__file__))
SRC_GRAPH = "人工离线归纳进阶边表 + 职业分类大典2022 + O*NET OnLine Related Occupations"
DISC_PATH = "常见成长路径示例，非晋升承诺；实际路径受地区产业与企业影响"
DISC_AI = "基于公开研究的暴露度评分，非岗位消失预测"
DISC_FALLBACK = "通用建议，未纳入统计口径"
CODE_PENDING = "编码待补录（职业分类大典 2022 细类码 / O*NET SOC）"

CHAINS = [
    {"id": "ch_cnc", "start": "n_caocJi", "label": "操机 / 数控操作工",
     "ai_trend": "操作类任务暴露度上升，编程 / 工艺 / 调试类相对更低",
     "ai_trend_source": "智联《AI 如何重构就业》+ WEF《2025 未来就业报告》任务级定性结论",
     "hops": [
        ("n_biancheng", "数控编程员（手工编程 / CAM）", "操作类任务暴露度上升，编程与工艺判断更难被替代", "机械识图与公差、G 代码、CAM 软件", "1–2 年"),
        ("n_gongyi", "工艺工程师 / 产线调试", "从单件加工走到整线参数与良率负责，议价权上移", "PLC 基础、MES 基础、公差与工装、SPC", "2–3 年"),
        ("n_zhineng", "智能制造 / 工业软件应用 / 产线数字化 / 生产管理", "把现场经验沉淀成数字化产线能力", "工业软件、数据看板、产线数字化、班组管理", "3–5 年")],
     "future": ["智能制造", "工业软件", "产线数字化", "生产管理"]},
    {"id": "ch_fin", "start": "n_kuaiji", "label": "会计 / 出纳",
     "ai_trend": "核算类任务暴露度上升，分析 / 资源配置 / 系统规则类相对更低",
     "ai_trend_source": "智联《AI 如何重构就业》+ WEF《2025 未来就业报告》任务级定性结论",
     "hops": [
        ("n_caiwu", "财务分析", "记账自动化后，经营解释与预算推演更值钱", "财务建模、业务口径、BI 工具", "1–2 年"),
        ("n_fpa", "FP&A / 管理会计", "从记录过去转为配置资源与情景预测", "滚动预测、成本性态、绩效管理", "2–3 年"),
        ("n_findig", "财务数字化 / 业财融合", "把财务规则写进系统，成为业务与系统的翻译层", "ERP 配置、数据治理、流程再造", "3–5 年")],
     "future": ["财务数字化", "业财融合", "数据治理"]},
    {"id": "ch_svc", "start": "n_kefu", "label": "客服",
     "ai_trend": "标准应答类任务暴露度上升，关系 / 设计 / 规则制定类相对更低",
     "ai_trend_source": "智联《AI 如何重构就业》+ WEF《2025 未来就业报告》任务级定性结论",
     "hops": [
        ("n_yunying", "用户运营", "标准问答被自助与 AI 接管，留存与分层运营更值钱", "用户分层、活动复盘、基础数据", "1–2 年"),
        ("n_cs", "客户成功 / 服务设计", "从接单响应转为设计服务链路与续费结果", "旅程地图、SOP 设计、续费指标", "2–3 年"),
        ("n_aitrain", "AI 服务训练与质检 / 体验管理", "训练与质检机器人、对体验结果负责", "语料标注、意图体系、质检规则、VOC", "3–5 年")],
     "future": ["AI 服务训练", "体验管理", "服务设计"]},
    {"id": "ch_des", "start": "n_sheji", "label": "平面设计",
     "ai_trend": "重复出图类任务暴露度上升，结构 / 系统 / 评审类相对更低",
     "ai_trend_source": "WEF《2025 未来就业报告》+ O*NET Related Occupations 任务级定性结论",
     "hops": [
        ("n_ui", "交互 / UI", "出图被生成工具压缩，信息结构与可用性更值钱", "交互原则、组件化、前端常识", "1–2 年"),
        ("n_pd", "产品设计", "从视觉交付转为对产品结果与约束负责", "需求拆解、设计系统、跨职能协作", "2–3 年"),
        ("n_aiwf", "AI 视觉工作流 / 设计系统", "把生成能力编排成可复用产线与规范", "提示工程资产化、设计令牌、质量基线", "3–5 年")],
     "future": ["AI 视觉工作流", "设计系统", "产品设计"]},
    {"id": "ch_iot", "start": "n_iot_dev", "label": "物联网嵌入式开发 / 工业物联网实施",
     "ai_trend": "单点调试与重复配置类任务暴露度上升，协议栈 / 产线数据贯通 / 业务约束理解相对更低",
     "ai_trend_source": "O*NET Job Zones + WEF《2025 未来就业报告》任务级定性结论",
     "hops": [
        ("n_bianyuan", "边缘计算运维 / 设备联网", "从单点嵌入式走到边缘侧采集与协议栈，现场联调更值钱", "工业协议、边缘网关、网络基础", "1–2 年"),
        ("n_ind_iot", "工业物联网实施 / MES 对接", "从设备联网走到产线数据贯通，业务约束理解更值钱", "MES 基础、数据字典、PLC 基础、看板", "2–3 年"),
        ("n_zhineng_iot", "智能制造 / 工业软件应用 / 产线数字化 / 生产管理", "把设备数据沉淀成可运营的产线能力", "工业软件、数据治理、产线数字化、项目管理", "3–5 年")],
     "future": ["智能制造", "工业软件", "产线数字化", "生产管理"]},
]

# (相近职业名, 相近理由, 转过去要补什么)
SIMILAR_RINGS = {
    "n_caocJi": [
        ("CNC 操作", "共用机床、装夹与刀具工具链，任务重叠度高", "岗前安全、设备型号差异、基础识图"),
        ("机加工", "同为现场切削加工，工序与量具经验可迁移", "加工中心换型、公差读图"),
        ("设备维护", "熟悉机床状态，异常判断与保养经验可迁移", "电气图、PLC 基础、点检体系"),
        ("质检", "共用图纸与公差语言，缺陷归因经验可迁移", "量具与 SPC、检验规范")
    ],
    "n_kuaiji": [
        ("出纳", "共用资金与凭证口径，日常单据处理重叠", "资金日报、银企对接"),
        ("审计助理", "共用凭证与内控口径，核查逻辑可迁移", "抽样方法、底稿规范"),
        ("税务助理", "共用账务口径，发票与申报链条衔接", "税种口径、申报系统"),
        ("成本会计", "共用核算科目，分摊与归集逻辑可迁移", "成本性态、BOM 口径")
    ],
    "n_kefu": [
        ("呼叫中心坐席", "共用标准问答与工单系统，响应流程重叠", "话术体系、工单分级"),
        ("售后支持", "共用客户问题链路，排查与安抚经验可迁移", "产品知识、退换规则"),
        ("电商客服", "共用平台会话与售后规则，触达场景接近", "平台规则、活动口径"),
        ("门店服务", "共用面对面投诉处理，情绪降级经验可迁移", "门店 SOP、现场授权")
    ],
    "n_sheji": [
        ("美工", "共用出图工具与套版流程，执行任务重叠", "品牌规范、层级判断"),
        ("品牌视觉", "共用视觉语言，从执行走到规范维护", "品牌手册、跨媒介一致性"),
        ("排版 / 印前", "共用版面与印艺约束，交付链条衔接", "印前工艺、色彩管理"),
        ("电商视觉", "共用批量出图场景，效率工具链可迁移", "转化口径、素材资产化")
    ],
    "n_iot_dev": [
        ("边缘计算运维", "共用设备协议与现场联调，任务链衔接", "网关配置、网络排障"),
        ("工业物联网实施", "共用采集点位与数据字典，实施链条重叠", "MES 接口、产线术语"),
        ("电气调试员", "共用现场信号与柜体，排查经验可迁移", "电气图、安全规范"),
        ("MES 实施", "共用产线数据口径，从设备侧走到系统侧", "业务流程、主数据")
    ]
}

# 语义化兜底相近组：组内两两建边，替代原先 k+7 循环凑数；首屏只渲染 chains + rings，不落到这些节点
GROUPS = {
    "制造现场": ["装配工", "焊工", "钣金工", "注塑工", "模具工", "计量员", "安全员", "叉车司机"],
    "物流供应链": ["仓储管理员", "物流调度", "电商拣货", "采购专员", "计划员", "跟单员", "报关员"],
    "职能支持": ["行政前台", "人事助理", "招聘专员", "培训助理", "薪酬专员", "法务助理", "合规专员", "文档工程师"],
    "客户服务": ["门店店长", "导购", "渠道专员", "商务助理", "投标专员", "售后支持", "课程顾问", "教务专员"],
    "技术实施": ["测试工程师", "运维工程师", "实施顾问", "售前支持", "技术支持", "数据标注员", "翻译助理"],
    "内容与运营": ["新媒体编辑", "直播运营", "社群运营", "内容审核"]
}

# 专业对口岗位的补充稳定节点：给「产线调试 / 工装夹具设计 / CAM 软件支持 / 服务设计 /
# 产线数字化 / 生产管理」各自独立 id，避免多个中文名包含匹配到同一个长名链末端。
# chain_scope 用于链归属硬断言；shared 表示可被多条链的专业共用。
EXTRA_OCC_NODES = [
    ("n_chanxian_tiaoshi", "产线调试", "ch_cnc"),
    ("n_gongzhuang", "工装夹具设计", "ch_cnc"),
    ("n_cam_support", "CAM 软件支持", "ch_iot"),
    ("n_service_design", "服务设计", "ch_svc"),
    ("n_chanxian_digital", "产线数字化", "ch_iot"),
    ("n_shengchan_guanli", "生产管理", "ch_iot"),
]

# 专业出口叶子 → 职业侧桥接（v2.3）
# 每个叶子补一条 similar_to 到职业链节点 + 一条 advances_to 到链中较早节点，
# 保证「点对口岗位看子图」时有相近职业、有 2–3 跳进阶链、有 future 标签。
# (leaf_id, attach_chain, similar_peer, advance_to, 相近理由, 进阶为什么, 补技能, 典型年限)
LEAF_BRIDGES = [
    ("n_chanxian_tiaoshi", "ch_cnc", "n_biancheng", "n_gongyi",
     "共用图纸、刀具与现场参数语言，换型与调试任务重叠",
     "从单台调试走到整线参数与良率负责，议价权上移",
     "SPC、公差与工装、PLC 基础、MES 基础", "1–2 年"),
    ("n_gongzhuang", "ch_cnc", "n_gongyi", "n_biancheng",
     "共用机械识图、公差与装夹约束，夹具方案与刀路互相牵制",
     "从夹具设计补到程序与刀路，形成工艺闭环",
     "G 代码、CAM 软件、切削参数", "1–2 年"),
    ("n_cam_support", "ch_iot", "n_ind_iot", "n_bianyuan",
     "CAM 软件与产线数据口径衔接，都靠主数据与工艺字典",
     "从软件支持往设备联网与产线数据贯通走，现场约束理解更值钱",
     "工业协议、边缘网关、数据字典、MES 基础", "1–2 年"),
    ("n_service_design", "ch_svc", "n_cs", "n_yunying",
     "共用客户旅程与 SOP 设计语言，服务链路任务重叠",
     "从设计单条链路走到用户分层与续费结果负责",
     "用户分层、活动复盘、VOC、旅程地图", "1–2 年"),
    ("n_chanxian_digital", "ch_iot", "n_ind_iot", "n_ind_iot",
     "共用产线数据字典与看板口径，实施链条直接衔接",
     "把单线数字化经验扩成整厂数据贯通与软件应用",
     "工业软件、数据治理、项目管理", "2–3 年"),
    ("n_shengchan_guanli", "ch_iot", "n_zhineng_iot", "n_bianyuan",
     "生产管理与智能制造末端共用产线指标与排程口径",
     "从班组管理补到设备数据与系统规则，成为业务与系统的翻译层",
     "工业协议、MES 基础、数据看板、流程再造", "2–3 年"),
]

# 专业 → 3 个互不相同的稳定节点 id；必须与 majors.json 的 to_occupations 逐项一致（下方硬断言）
MAJOR_OCC = {
    "m_iot":    [("物联网嵌入式开发", "n_iot_dev"), ("边缘计算运维", "n_bianyuan"), ("工业物联网实施", "n_ind_iot")],
    "m_cnc":    [("数控操作工", "n_caocJi"), ("数控编程员", "n_biancheng"), ("设备维护", "sim_ch_cnc_2")],
    "m_acc":    [("出纳", "sim_ch_fin_0"), ("财务分析", "n_caiwu"), ("管理会计", "n_fpa")],
    "m_visual": [("平面设计", "n_sheji"), ("交互 / UI", "n_ui"), ("品牌视觉", "sim_ch_des_1")],
    "m_mech":   [("工艺工程师", "n_gongyi"), ("产线调试", "n_chanxian_tiaoshi"), ("工装夹具设计", "n_gongzhuang")],
    "m_cs":     [("工业软件应用", "n_zhineng_iot"), ("MES 实施", "sim_ch_iot_3"), ("CAM 软件支持", "n_cam_support")],
    "m_mkt":    [("用户运营", "n_yunying"), ("客户成功", "n_cs"), ("服务设计", "n_service_design")],
    "m_ecom":   [("用户运营", "n_yunying"), ("客服", "n_kefu"), ("体验管理", "n_aitrain")],
    "m_auto":   [("电气调试员", "sim_ch_iot_2"), ("边缘计算运维", "n_bianyuan"), ("工业物联网实施", "n_ind_iot")],
    "m_ind":    [("智能制造", "n_zhineng_iot"), ("产线数字化", "n_chanxian_digital"), ("生产管理", "n_shengchan_guanli")],
}

majors_doc = json.load(open(os.path.join(BASE, "majors.json"), encoding="utf-8"))
occ_doc = json.load(open(os.path.join(BASE, "occupations.json"), encoding="utf-8"))
exposure_rows = list(csv.DictReader(open(os.path.join(BASE, "ai_exposure.csv"), encoding="utf-8")))


def match_exposure(nid, name):
    """仅当命中『有真实数值来源』的公开研究行时，才允许写入数值评分。

    ① node_id 精确绑定优先：命中待补录行（ai_exposure 为空）直接返回 None，
       且不退回名字匹配，避免跨链近名节点意外拿到别的职业的数值。
    ② 兼容现有 9 行：按职业名/别名包含匹配（这些行 node_id 为空）。
    """
    for r in exposure_rows:
        if r.get("node_id", "").strip() == nid:
            return r if r.get("ai_exposure", "").strip() else None
    for r in exposure_rows:
        if not r.get("ai_exposure", "").strip():
            continue
        keys = [k.strip() for k in r["occupation"].replace("（", "/").replace("）", "").split("/") if k.strip()]
        for k in keys:
            if k and (k in name or name in k):
                return r
    return None


nodes, edges, seen = [], [], set()
chain_ids = {c["id"] for c in CHAINS}
CHAIN_TERMINALS = {c["id"]: c["hops"][-1][0] for c in CHAINS}


def add_node(nid, name, ntype, aliases=None, region="", trend=None, trend_src=None,
             source=SRC_GRAPH, chain_scope=None):
    if nid in seen:
        return nid
    seen.add(nid)
    row = match_exposure(nid, name)
    n = {
        "id": nid, "name": name, "type": ntype, "aliases": aliases or [],
        "code": None, "code_status": CODE_PENDING,
        "ai_exposure": float(row["ai_exposure"]) if row else None,
        "ai_status": "sourced" if row else "未纳入统计口径",
        "ai_source": row["source"] if row else None,
        "ai_year": row["year"] if row else None,
        "ai_口径": row["研究口径"] if row else None,
        "ai_tasks": row["易被替代的任务"] if row else None,
        "ai_valuable": row["反而更值钱的能力"] if row else None,
        "ai_trend_qual": trend, "ai_trend_source": trend_src,
        "ai_disclaimer": DISC_AI,
        "region_hint": region, "chain_scope": chain_scope,
        "source": source, "year": 2025,
        "口径": "离线归纳，未纳入统计口径" if row is None else row["研究口径"]
    }
    nodes.append(n)
    return nid


def find_node_by_id(nid):
    return next((n for n in nodes if n["id"] == nid), None)


def add_similar(a, b, reason, gap, score, curated=True, edge_kind="curated"):
    edges.append({"type": "similar_to", "from": a, "to": b, "bidirectional": True,
                  "相似度": score, "相近理由": reason, "转岗门槛": "低—中",
                  "需补技能": gap, "curated": curated, "edge_kind": edge_kind,
                  "source": "O*NET OnLine Related Occupations + 人工离线归纳", "year": 2025,
                  "口径": "职业任务相似度，非在招职位数" if curated else "同职业带任务重叠（兜底），未纳入统计口径"})


def add_advance(a, b, why, skills, years, trend, edge_kind="chain"):
    edges.append({"type": "advances_to", "from": a, "to": b, "bidirectional": False,
                  "典型年限": years, "需补技能 / 证书": skills, "触发条件": why,
                  "AI 暴露度变化方向": trend, "下一跳可延伸方向": "见链路末端 future 标签",
                  "curated": True, "edge_kind": edge_kind, "source": SRC_GRAPH, "year": 2025,
                  "口径": "常见成长路径示例", "disclaimer": DISC_PATH})


chain_out = []
for ch in CHAINS:
    cid, trend, tsrc = ch["id"], ch["ai_trend"], ch["ai_trend_source"]
    prev = ch["start"]
    add_node(prev, ch["label"], "岗位", ch["label"].split(" / "), "长三角 / 珠三角制造业带",
             trend, tsrc, chain_scope=cid)
    hop_out = []
    for nid, name, why, skills_str, years in ch["hops"]:
        skills = [s.strip() for s in skills_str.split("、") if s.strip()]
        add_node(nid, name, "职业", [name], "制造业 / 服务业密集省份机会更集中",
                 trend, tsrc, chain_scope=cid)
        add_advance(prev, nid, why, skills, years, trend)
        hop_out.append({"id": nid, "name": name, "why": why, "skills": skills, "years": years})
        prev = nid
    nodes_by_id = {n["id"]: n for n in nodes}
    nodes_by_id[prev]["future_tags"] = ch["future"]

    ring_out = []
    for i, (sname, reason, gap) in enumerate(SIMILAR_RINGS.get(ch["start"], [])):
        sid = "sim_%s_%d" % (cid, i)
        add_node(sid, sname, "岗位", [sname], "同产业带通用", trend, tsrc, chain_scope=cid)
        add_similar(ch["start"], sid, reason, gap, round(0.62 + i * 0.03, 2), True, "ring")
        add_advance(sid, ch["start"], "以当前相近职业为起点回切主链，重新生成链路",
                    ["按主链首跳补技能"], "0.5–1 年", trend, "ring_switch")
        ring_out.append({"id": sid, "name": sname, "相近理由": reason, "需补技能": gap})

    chain_out.append({
        "id": cid, "start": ch["start"], "start_name": ch["label"], "label": ch["label"],
        "ai_trend": trend, "ai_trend_source": tsrc,
        "hop_ids": [ch["start"]] + [h[0] for h in ch["hops"]],
        "hops": hop_out, "future": ch["future"], "ring": ring_out,
        "disclaimer": DISC_PATH, "disclaimer_ai": DISC_AI
    })

chain_by_id = {c["id"]: c for c in chain_out}
chain_trend = {c["id"]: c["ai_trend"] for c in CHAINS}


def node_belongs_to_chain(nid, cid):
    """节点归属校验：在 default_chain 的 hop_ids / ring 里，或 chain_scope 为该链 / shared。"""
    n = find_node_by_id(nid)
    if not n:
        return False
    allowed = set(chain_by_id[cid]["hop_ids"]) | {r["id"] for r in chain_by_id[cid]["ring"]}
    if nid in allowed:
        return True
    return n["chain_scope"] in (cid, "shared")


# 专业对口补充节点（稳定 id，先于专业循环创建）
for nid, name, scope in EXTRA_OCC_NODES:
    add_node(nid, name, "岗位", [name], "按地区产业结构分布",
             source="人工离线归纳专业对口岗位", chain_scope=scope)

# 专业 → 对口岗位：完全按 majors.json 的 node id 直连，禁止任何中文名包含匹配
major_check = {}
for m in majors_doc["entries"]:
    mid = m["id"]
    assert mid in MAJOR_OCC, "MAJOR_OCC 缺少 %s" % mid
    assert m["default_chain"] in chain_ids, "专业 %s 的 default_chain 不存在" % m["name"]
    spec = MAJOR_OCC[mid]
    doc_spec = [(x["name"], x["node"]) for x in m["to_occupations"]]
    assert doc_spec == spec, "majors.json 与 MAJOR_OCC 不一致：%s" % m["name"]
    assert len({nid for _, nid in spec}) == 3, "专业 %s 的对口岗位节点 id 有重复" % m["name"]
    for _, oid in spec:
        assert find_node_by_id(oid), "专业 %s 指向不存在的节点 %s" % (m["name"], oid)
        # 跨链末端错位硬断言
        for other_cid, terminal in CHAIN_TERMINALS.items():
            if other_cid != m["default_chain"]:
                assert oid != terminal, "专业 %s 的对口岗位错挂到 %s 链末端 %s" % (m["name"], other_cid, terminal)
        # v2.3：链与岗位一致性硬断言，杜绝「专业挂 A 链却绑 B 链环节点」
        assert node_belongs_to_chain(oid, m["default_chain"]), \
            "专业 %s（%s）的对口岗位 %s 不属于该链，存在跨链借用" % (m["name"], m["default_chain"], oid)
    add_node(mid, m["name"], "专业", [m["name"]], "按地区产业结构分布",
             source="教育部本科/高职专业目录", chain_scope=m["default_chain"])
    for oname, oid in spec:
        add_advance(mid, oid, "专业对口出口（非岗位数量统计）", [], "0 年（毕业入口）",
                    "入口不适用", "major_entry")
        add_similar(mid, oid, "培养方案与职业任务对应", "实习或实训", 0.6,
                    True, "major_to_occupation")
    major_check[mid] = [oid for _, oid in spec]

# v2.3：专业出口叶子补职业侧连接，点进去有相近职业 + 2–3 跳进阶链
for leaf, cid, peer, adv_to, sim_reason, adv_why, skills_str, years in LEAF_BRIDGES:
    assert find_node_by_id(leaf), "叶子节点 %s 不存在" % leaf
    assert find_node_by_id(peer) and find_node_by_id(adv_to), "桥接目标不存在：%s / %s" % (peer, adv_to)
    assert node_belongs_to_chain(peer, cid) and node_belongs_to_chain(adv_to, cid), \
        "叶子 %s 的桥接目标不在 %s 链" % (leaf, cid)
    add_similar(leaf, peer, sim_reason, "按目标岗位补齐工具链与现场规范", 0.66,
                True, "leaf_similar")
    add_advance(leaf, adv_to, adv_why,
                [s.strip() for s in skills_str.split("、") if s.strip()], years,
                chain_trend[cid], "leaf_bridge")

# 语义化兜底相近组（组内两两），全部标注未纳入统计口径，首屏不渲染
for gi, (gname, members) in enumerate(GROUPS.items()):
    ids = []
    for i, name in enumerate(members):
        ids.append(add_node("f_%s_%02d" % (gi, i), name, "岗位", [name],
                            "各地通用，强度随产业结构变化",
                            source="人工离线归纳相近职业带", chain_scope="fallback"))
    for i in range(len(ids)):
        for j in range(i + 1, len(ids)):
            add_similar(ids[i], ids[j],
                        "同属「%s」职业带、可迁移任务重叠（兜底相近关系）" % gname,
                        "通用技能补齐，未纳入统计口径", round(0.60 + ((i + j) % 4) * 0.03, 2),
                        False, "fallback_group")

# 硬校验：单一数据源一致性
for o in occ_doc["entries"]:
    if o.get("chain"):
        assert o["chain"] in chain_ids, "occupations.json 的 chain %s 不存在" % o["chain"]
    if o.get("node"):
        assert find_node_by_id(o["node"]), "occupations.json 的 node %s 不存在" % o["node"]

# 叶子子图回归：每个叶子必须有职业侧相近边、进阶出边，且能走 ≥2 跳
for leaf, cid, peer, adv_to, *_ in LEAF_BRIDGES:
    sims = [e for e in edges if e["type"] == "similar_to" and e["edge_kind"] == "leaf_similar"
            and (e["from"] == leaf or e["to"] == leaf)]
    advs = [e for e in edges if e["type"] == "advances_to" and e["from"] == leaf
            and e["edge_kind"] == "leaf_bridge"]
    assert sims and advs, "叶子 %s 缺职业侧连接" % leaf
    hops, cur, guard = 0, leaf, set()
    while hops < 4 and cur not in guard:
        guard.add(cur)
        step = next((e for e in edges if e["type"] == "advances_to"
                     and e["from"] == cur and e["curated"] is not False), None)
        if not step:
            break
        hops += 1
        cur = step["to"]
    assert hops >= 2, "叶子 %s 子图链路不足 2 跳（实际 %d）" % (leaf, hops)

sourced = sum(1 for n in nodes if n["ai_status"] == "sourced")
pending_rows = sum(1 for r in exposure_rows
                   if not r.get("ai_exposure", "").strip() and r.get("node_id", "").strip())
assert len(nodes) >= 60, "节点不足 60"
assert len(edges) >= 120, "边不足 120"
assert len(CHAINS) >= 3, "完整链不足 3"
assert sourced >= 8, "有来源的暴露度节点过少"

graph = {
    "meta": {
        "version": "v2.3", "generated_by": "data/build_graph.py",
        "single_source": "majors.json + occupations.json + ai_exposure.csv + 本脚本链定义；前端与服务端共用，禁止内联副本",
        "major_node_binding": "id（majors.json to_occupations[].node → career_graph.json nodes[].id）",
        "major_name_lookup": "已废弃：不再用中文名包含匹配反查专业对口岗位，避免跨链近名节点错位与重复命中",
        "major_dedup_ok": True,
        "major_chain_terminal_guard": "已断言：任一专业不得把对口岗位挂到其它链的 hop 末端（如 ch_iot 专业不得挂 n_zhineng）",
        "chain_consistency_guard": "已断言：专业的 3 个对口岗位节点必须归属 default_chain（hop_ids/ring 或 chain_scope 同链/shared）；电气自动化技术已改挂 ch_iot 且三岗位全对齐 iot 侧",
        "major_node_map": major_check,
        "extra_occ_nodes": [nid for nid, _, _ in EXTRA_OCC_NODES],
        "leaf_bridges": [{"leaf": b[0], "chain": b[1], "similar_peer": b[2], "advance_to": b[3]}
                         for b in LEAF_BRIDGES],
        "leaf_bridge_note": "6 个专业出口叶子已补 leaf_similar + leaf_bridge 边，点对口岗位可得到职业侧相近卡片与 2–3 跳进阶链；这些边不进入首屏默认链",
        "node_count": len(nodes), "edge_count": len(edges), "complete_chains": len(CHAINS),
        "curated_edge_count": sum(1 for e in edges if e["curated"]),
        "fallback_edge_count": sum(1 for e in edges if not e["curated"]),
        "edge_kind_counts": {k: sum(1 for e in edges if e["edge_kind"] == k)
                             for k in sorted({e["edge_kind"] for e in edges})},
        "ai_exposure_binding": "node_id 精确优先 + 职业名兼容；ai_exposure 为空的待补录行不生效",
        "ai_exposure_sourced_nodes": sourced,
        "ai_exposure_pending_rows": pending_rows,
        "ai_exposure_pending_note": "ch_iot 链 4 个节点已在 ai_exposure.csv 铺好 node_id 待补录行（数值为空），补真实公开研究数值并重跑生成器即自动生效；当前仍为『未纳入统计口径』+ 定性趋势，禁止自算填充",
        "ai_exposure_note": "数值仅来自 ai_exposure.csv 有来源的行（共 %d 个节点）；其余 ai_exposure=null，展示『未纳入统计口径』+ 定性趋势，不展示自算数值" % sourced,
        "risk_line_rule": "前端与免费层统一调 server/graph.js renderRiskLine；未纳入统计口径的节点只输出定性文案，绝不拼接数值",
        "code_note": "全部节点 code=null，展示『%s』；禁止输出占位假码" % CODE_PENDING,
        "demo_surface": "chains.hops + chains.ring；兜底相近组节点不进入首屏与演示链路",
        "region_status": "分地区数据未提供，报告板块 b) 强制降级（见 server/graph.js renderRegionBlock）",
        "disclaimer_path": DISC_PATH, "disclaimer_ai": DISC_AI, "disclaimer_fallback": DISC_FALLBACK,
        "note": "静态 JSON 随应用发布；无爬虫、无实时抓取。未覆盖职业由别名词表模糊归一 + 通用建议兜底。"
    },
    "nodes": nodes, "edges": edges, "chains": chain_out
}

out = os.path.join(BASE, "career_graph.json")
with open(out, "w", encoding="utf-8") as fp:
    json.dump(graph, fp, ensure_ascii=False, indent=2)
print("OK nodes=%d edges=%d curated=%d fallback=%d chains=%d ai_sourced=%d ai_pending=%d leaf_bridges=%d major_binding=id -> %s"
      % (len(nodes), len(edges), graph["meta"]["curated_edge_count"],
         graph["meta"]["fallback_edge_count"], len(CHAINS), sourced, pending_rows,
         len(LEAF_BRIDGES), out))
