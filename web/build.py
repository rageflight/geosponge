"""把各层的输出汇成前端读的一份 JSON：web/static/data/live.json。

读取（都是现有模块的输出，不改它们）：
- phase1/*.csv                         因素、权重矩阵、状态依赖、休眠连线、传导规则
- var/model/ledger/forecasts.jsonl     统计层预测账本，取最新一批
- var/out/snapshot.json                抓取管道的公开快照（节点冲击 + 影响分前 500 的事件簇）
- model/data/neighbors.csv             陆地接壤/近邻（Natural Earth 派生）
- web/links.py                         同盟、敌对等国家间关系（人工整理，带事实/推断标注）

任何一项缺失都不报错，前端会显示「该层暂无数据」。
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import math
import os
from pathlib import Path

from . import links as links_mod

WEB_DIR = Path(__file__).resolve().parent
GEOSPONGE_DIR = WEB_DIR.parent
STATIC = WEB_DIR / "static"


def var_dir() -> Path:
    return Path(os.environ.get("GEOSPONGE_DATA", GEOSPONGE_DIR / "var")).expanduser()


# 统计层各目标的通俗说明与回测成绩（来源：model/results/2026-12-02_backtest_summary.md，UCDP 1989–2026-10，
# 测试年 2000–2026 逐年重训）。新一轮回测后同步更新这里。
TARGETS = [
    dict(id="T02_conflict_12m", short="12 个月内爆发致命冲突",
         plain="未来 12 个月，这个国家卷入的有组织武装冲突累计死亡达到 25 人以上的概率",
         skill="回测中比「照搬过去」的基线准 20%（Brier 技能分 0.20），整体校准良好；在 20%–50% 区间略偏高。"),
    dict(id="T04_war_12m", short="12 个月内达到战争级",
         plain="未来 12 个月累计死亡达到 1000 人以上（战争级）的概率",
         skill="回测技能分 0.21。注意：在 10%–30% 区间明显偏高，例如报 25% 时实际只发生约 14%。"),
    dict(id="T01_conflict_3m", short="3 个月内爆发致命冲突",
         plain="未来 3 个月累计死亡达到 25 人以上的概率",
         skill="回测技能分 0.26（对「照搬过去」基线），校准良好。"),
    dict(id="X_conflict_1m", short="下个月爆发致命冲突",
         plain="下个月死亡达到 25 人以上的概率",
         skill="回测技能分 0.25。对从未打过仗的国家几乎无法提前一个月预警（新爆发的命中率很低）。"),
    dict(id="T11_onesided_12m", short="12 个月内针对平民的大规模暴力",
         plain="未来 12 个月，武装方单方面杀害平民累计 25 人以上的概率",
         skill="回测技能分 0.14，是几个目标里最弱的。"),
]
T05_ID = "T05_intensity_3m"
NUCLEAR = {"USA", "RUS", "CHN", "GBR", "FRA", "IND", "PAK", "ISR", "PRK"}   # 事实：SIPRI 年鉴口径
# 抓取管道的 family → 通俗名称
FAMILY_NAMES = {
    "violence": "交火/袭击", "mass_violence": "大规模暴力", "coercion": "胁迫", "threat": "威胁",
    "posture": "军事部署", "protest": "抗议", "sanction": "制裁", "agreement": "签署协议",
    "cooperation": "外交合作", "natural:EQ": "地震", "natural:TC": "热带气旋", "natural:FL": "洪水",
    "natural:VO": "火山", "natural:DR": "干旱", "natural:WF": "野火", "natural": "自然灾害",
}
HIDDEN_FAMILIES = {"domestic_security", "domestic_unattributed"}   # 管道已降权的国内治安类，不上地球


def _csv(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with open(path, encoding="utf-8-sig", newline="") as f:
        return [{k.strip(): (v or "").strip() for k, v in r.items() if k} for r in csv.DictReader(f)]


def _num(s, default=None):
    try:
        return float(str(s).replace("−", "-").replace("+", ""))
    except (TypeError, ValueError):
        return default


# ---------------------------------------------------------------- 因素网络

# 休眠连线的机器可读形式（与 phase1/dormant_edges.csv 一一对应，文字说明仍以 CSV 为准）
DORMANT_RULES = {
    "D1": dict(src="CHK", tgt="GLB", w=0.40, on=("CHK", ">", 0.60), off=0.45),
    "D2": dict(src="CON", tgt="CON", w=0.30, on=("CON", ">", 0.60), off=0.40, cross="alliance"),
    "D3": dict(src="CON", tgt="NUC", w=0.50, on=("CON", ">", 0.75), off=0.55, needs="nuclear"),
    "D4": dict(src="SANC", tgt="ENE", w=0.30, on=("SANC", ">", 0.60), off=0.45, cross="sanction"),
    "D5": dict(src="RES", tgt="DEC", w=0.35, on=("DEC", ">", 0.50), off=0.35),
    "D6": dict(src="FOOD", tgt="LEG", w=-0.30, on=("FOOD", ">", 0.60), off=0.45),
    "D7": dict(src="UNR", tgt="CON", w=0.30, on=("LEG", "<", -0.50), off=-0.35),
    "D8": dict(src="DEBT", tgt="GROW", w=0.30, on=("DEBT", ">", 0.70), off=0.55),
}


def factor_network(phase1: Path) -> dict:
    nodes = _csv(phase1 / "nodes.csv")
    edges = _csv(phase1 / "edges.csv")
    codes = {n["code"] for n in nodes}
    out_nodes = [{
        "code": n["code"], "name": n.get("display_name") or n["name"], "full_name": n["name"],
        "group": n.get("group", ""), "dimension": n.get("dimension", ""), "level": n.get("level", ""),
        "definition": n.get("definition", ""), "positive_means": n.get("positive_means", ""),
        "lambda": _num(n.get("self_decay_lambda"), 0.9),
    } for n in nodes]
    out_edges = []
    for e in edges:
        if e["source"] not in codes or e["target"] not in codes:
            continue
        out_edges.append({
            "id": e["id"], "s": e["source"], "t": e["target"], "w": _num(e["w_init"], 0.0),
            "lo": _num(e.get("w_low")), "hi": _num(e.get("w_high")), "label": e.get("label", ""),
            "sd": e.get("state_dependent", ""), "basis": e.get("basis", ""), "type": e.get("edge_type", ""),
        })
    dormant = []
    for d in _csv(phase1 / "dormant_edges.csv"):
        rule = DORMANT_RULES.get(d["id"])
        if rule and rule["src"] in codes and rule["tgt"] in codes:
            dormant.append({"id": d["id"], "edge": d["edge"], "meaning": d["meaning"], "label": d["label"],
                            "basis": d.get("basis", ""), **rule})
    sd = [{"id": d["id"], "edge": d["edge"], "formula": d.get("formula", ""), "meaning": d["meaning"],
           "label": d["label"]} for d in _csv(phase1 / "state_dependent.csv")]
    rules = [{"id": r["id"], "name": r["name"], "rule": r["rule"], "weight": r["weight"], "label": r["label"]}
             for r in _csv(phase1 / "transmission_rules.csv")]
    return {"nodes": out_nodes, "edges": out_edges, "dormant": dormant, "state_dependent": sd,
            "transmission": rules}


# ---------------------------------------------------------------- 统计层预测

def latest_forecasts(ledger: Path) -> tuple[dict | None, dict]:
    """返回 (批次信息, {iso3: {target: p}})，只取最新一批（同一 run_id）。"""
    if not ledger.exists():
        return None, {}
    recs = []
    with open(ledger, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    recs.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
    if not recs:
        return None, {}
    pref = [r for r in recs if r.get("model") == "ens"] or recs
    run = max(r["run_id"] for r in pref)
    batch = [r for r in pref if r["run_id"] == run]
    by_iso: dict = {}
    classes = None
    for r in batch:
        by_iso.setdefault(r["iso3"], {})[r["target"]] = r["p"]
        if r.get("classes"):
            classes = r["classes"]
    r0 = batch[0]
    info = {"run_id": run, "issued_at": r0.get("issued_at"), "issue_month": r0.get("issue_month"),
            "data_cutoff": r0.get("data_cutoff"), "model": r0.get("model"),
            "model_version": r0.get("model_version"), "n": len(batch), "t05_classes": classes,
            "windows": {r["target"]: r.get("window") for r in batch},
            "claim_type": r0.get("claim_type", "模型推断")}
    return info, by_iso


# ---------------------------------------------------------------- 抓取管道

def load_snapshot(path: Path) -> dict | None:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None


def events_from_snapshot(snap: dict, names: dict) -> list[dict]:
    out = []
    for e in snap.get("top_events", []):
        fam = e.get("family") or ""
        if fam in HIDDEN_FAMILIES or e.get("lat") is None or e.get("lon") is None:
            continue
        base = fam.split(":")[0]
        out.append({
            "id": str(e.get("cluster_id")), "family": fam,
            "kind": FAMILY_NAMES.get(fam) or FAMILY_NAMES.get(base) or fam,
            "natural": base == "natural",
            "iso3": e.get("country_iso3"), "actor1": e.get("actor1_iso3"), "actor2": e.get("actor2_iso3"),
            "lat": e["lat"], "lon": e["lon"], "first_seen": e.get("first_seen"), "last_seen": e.get("last_seen"),
            "title": e.get("title") or "", "url": e.get("url"), "sources": e.get("sources"),
            "n_outlets": e.get("n_outlets"), "fatalities": e.get("fatalities"),
            "chokepoint": e.get("chokepoint"), "impact": e.get("impact") or 0.0,
            "factors": {k: e.get(k) for k in ("severity", "actor_weight", "geo_criticality", "credibility",
                                               "time_decay", "anomaly")},
            "label": "事实（据报道）；影响分为模型推断",
        })
    out.sort(key=lambda e: -e["impact"])
    return out


# ---------------------------------------------------------------- 国家状态

def country_state(iso: str, p: dict, shocks: list[dict]) -> dict:
    """每国的节点值：CON、LEG 由统计层概率换算，其余来自事件冲击。完整 FCM 状态待引擎上线。"""
    x: dict[str, float] = {}
    for s in shocks:
        x[s["node"]] = x.get(s["node"], 0.0) + (s.get("shock") or 0.0)
    x = {k: max(-1.0, min(1.0, v)) for k, v in x.items()}
    t05 = p.get(T05_ID)
    if isinstance(t05, list) and t05:
        # 五级烈度的期望等级 / 4 → [0, 1]
        con = sum(i * q for i, q in enumerate(t05)) / (len(t05) - 1)
        x["CON"] = round(max(con, x.get("CON", 0.0)), 3)
    elif "T02_conflict_12m" in p:
        x["CON"] = round(max(p["T02_conflict_12m"] ** 0.7, x.get("CON", 0.0)), 3)
    if "T11_onesided_12m" in p:
        x["LEG"] = round(min(x.get("LEG", 0.0), -0.8 * p["T11_onesided_12m"]), 3)
    p12 = p.get("T02_conflict_12m", 0.0) if isinstance(p.get("T02_conflict_12m"), (int, float)) else 0.0
    ev = sum(abs(v) for v in x.values())
    tension = max(0.0, min(1.0, 0.75 * p12 + 0.25 * math.tanh(ev / 2)))
    return {"x": {k: round(v, 3) for k, v in x.items()}, "tension": round(tension, 3)}


def build(out: Path | None = None, var: Path | None = None, phase1: Path | None = None) -> Path:
    var = var or var_dir()
    phase1 = phase1 or GEOSPONGE_DIR / "phase1"
    out = out or STATIC / "data" / "live.json"
    geo = json.loads((STATIC / "data" / "countries.geojson").read_text(encoding="utf-8"))
    names = {f["properties"]["iso3"]: f["properties"]["name_zh"] for f in geo["features"]
             if f["properties"].get("iso3")}

    net = factor_network(phase1)
    finfo, fc = latest_forecasts(var / "model" / "ledger" / "forecasts.jsonl")
    snap = load_snapshot(var / "out" / "snapshot.json")
    shocks_by_iso: dict = {}
    dyads: dict = {}
    if snap:
        for s in snap.get("node_shocks", []):
            shocks_by_iso.setdefault(s["iso3"], []).append(s)
            cp = s.get("counterpart_iso3")
            if cp and cp != s["iso3"]:
                key = tuple(sorted((s["iso3"], cp)))
                d = dyads.setdefault(key, {"a": key[0], "b": key[1], "nodes": {}, "total": 0.0})
                d["nodes"][s["node"]] = round(d["nodes"].get(s["node"], 0.0) + abs(s["shock"]), 3)
                d["total"] += abs(s["shock"])

    countries = []
    for f in geo["features"]:
        pr = f["properties"]
        iso = pr.get("iso3")
        if not iso or iso == "ATA":
            continue
        p = fc.get(iso, {})
        st = country_state(iso, p, shocks_by_iso.get(iso, []))
        countries.append({"iso3": iso, "name": pr["name_zh"], "name_en": pr["name"], "lat": pr["lat"],
                          "lng": pr["lng"], "nuclear": iso in NUCLEAR, "p": p, **st})

    neighbors = [(r["iso3_a"], r["iso3_b"]) for r in _csv(GEOSPONGE_DIR / "model" / "data" / "neighbors.csv")]
    rels = [{"a": a, "b": b, "type": t, "strength": s, "label": lab, "note": note}
            for a, b, t, s, lab, note in links_mod.LINKS]
    events = events_from_snapshot(snap, names) if snap else []

    data = {
        "schema": "geosponge.web/1",
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "status": {
            "forecast": finfo,
            "events": ({"as_of": snap.get("as_of"), "generated_at": snap.get("generated_at"),
                        "sources": snap.get("sources", []), "attribution": snap.get("attribution"),
                        "label": snap.get("label"), "n": len(events)} if snap else None),
            "factors": {"n_nodes": len(net["nodes"]), "n_edges": len(net["edges"])},
            "fcm_engine": False,
        },
        "targets": TARGETS,
        "network": net,
        "countries": countries,
        "neighbors": neighbors,
        "relations": rels,
        "dyads": sorted(dyads.values(), key=lambda d: -d["total"])[:300],
        "events": events,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(out)
    return out
