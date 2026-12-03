"""给每个「因素 × 国家」节点找一个有地理意义的位置 → web/static/data/places.json

运行（需要联网下载公开数据，结果提交进仓库，平时不必重跑）：
    python -m geosponge.web.tools.build_places --cache /tmp/geo

数据（都允许商用）：
- Natural Earth 10m 人口聚居地、港口（公有领域）           https://www.naturalearthdata.com
- WRI Global Power Plant Database v1.3（CC BY 4.0）       https://datasets.wri.org/dataset/globalpowerplantdatabase
- 航运要道坐标：app.js 里的 CHOKEPOINTS（地理事实）
- 敌对关系：web/links.py（人工整理，事实/推断已标注）
冲突、灾害类节点的位置在前端按实时事件坐标动态放置（见 app.js placeDynamic），这里只给静态兜底位置。
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import urllib.request
from pathlib import Path

from shapely.geometry import Point, shape
from shapely.strtree import STRtree

from .. import links as links_mod

STATIC = Path(__file__).resolve().parents[1] / "static"
NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
URLS = {
    "places": NE + "ne_10m_populated_places_simple.geojson",
    "ports": NE + "ne_10m_ports.geojson",
    "power": "https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv",
}
SOURCES = {
    "ne_places": {"name": "Natural Earth 人口聚居地", "license": "公有领域"},
    "ne_ports": {"name": "Natural Earth 港口", "license": "公有领域"},
    "wri_power": {"name": "WRI 全球电厂数据库 v1.3", "license": "CC BY 4.0"},
    "chokepoint": {"name": "航运要道坐标", "license": "地理事实"},
    "frontier": {"name": "本国国土上离对手最近的一点（Natural Earth 国界 + links.py 敌对关系）", "license": "公有领域"},
    "label": {"name": "国家标注点（Natural Earth）", "license": "公有领域"},
}
# 要道坐标与 app.js 的 CHOKEPOINTS 保持一致
CHOKEPOINTS = [("霍尔木兹海峡", 26.57, 56.25), ("马六甲海峡", 2.5, 101.2), ("曼德海峡", 12.6, 43.35), ("苏伊士运河", 30.6, 32.33),
               ("土耳其海峡", 41.12, 29.07), ("巴拿马运河", 9.08, -79.68), ("台湾海峡", 24.5, 119.5), ("直布罗陀海峡", 35.95, -5.6),
               ("好望角", -34.36, 18.47), ("丹麦海峡群", 55.6, 12.7), ("多佛尔海峡", 51.0, 1.5)]

# 每个因素放在哪里、为什么。kind 决定取哪一类地点；why 显示在界面上。
RULES = {
    # 政府、国家实力、外交：首都
    "POW": ("capital", "国家实力的决策中心在首都"), "LEG": ("capital", "政权所在地"), "CAP": ("capital", "中央政府所在地"),
    "FACT": ("capital", "派系争夺发生在权力中心"), "ELIT": ("capital", "精英集中在首都"), "MIL": ("capital", "国防决策在首都"),
    "DIP": ("capital", "外交在首都进行"), "ALL": ("capital", "结盟由首都决定"), "NAT": ("capital", "民族主义动员多在首都集会"),
    "CRED": ("capital", "承诺由首都作出"), "INDV": ("frontier", "不可分的议题多是争议领土，放在离对手最近的国土"),
    "NUC": ("nuclear", "最大的核电站（核武器位置不公开，用核设施代表核能力）"),
    # 金融、货币：最大的世界城市（金融中心）
    "FIN": ("fincenter", "金融中心"), "FX": ("fincenter", "外汇市场所在的金融中心"), "DEBT": ("fincenter", "债券市场所在的金融中心"),
    "GLB": ("fincenter", "全球经济冲击先到达金融中心"), "GROW": ("bigcity", "最大的经济中心城市"), "TECH": ("bigcity", "技术产业集中的最大城市"),
    # 人口、社会：大城市
    "DEM": ("bigcity", "人口最集中的城市"), "UNR": ("bigcity", "动荡多在大城市爆发"), "POL": ("city2", "第二大城市（与首都形成对照）"),
    "ETH": ("periphery", "离首都最远的大城市，族群边缘地区的代表"), "MIG": ("periphery", "人口流动多发生在边缘地区"),
    "HLTH": ("bigcity", "疫病在人口最密的城市传播最快"),
    # 贸易、运输：港口和要道
    "TRD": ("port", "最主要的港口"), "LOG": ("port", "最主要的港口"), "TEXP": ("port2", "第二大港口"), "DEC": ("port2", "第二大港口"),
    "SANC": ("port", "制裁在港口和海关执行"), "GFOOD": ("port", "进口粮食从港口进入"), "CHK": ("chokepoint", "离本国最近的航运要道"),
    # 能源、资源、水
    "ENE": ("fossil", "最大的油气或煤电厂"), "WAT": ("hydro", "最大的水电站（水坝所在的河流）"),
    "RES": ("label", "位置为示意：矿产分布数据待接入"), "FOOD": ("bigcity", "粮价上涨最先冲击人口最密的大城市（耕地数据接入后会改放主产区）"),
    # 军事对峙：离对手最近的国土
    "POS": ("frontier", "离对手最近的国土"), "GRY": ("frontier", "灰色地带行动多在争议边界"), "PRX": ("frontier", "代理人冲突在靠近对手的地区"),
    "MISP": ("frontier", "误判最可能发生在两军接触的前沿"), "PTR": ("capital", "实力对比的决策中心"),
    "HIST": ("frontier", "过去冲突的前线"),
    # 冲突、气象、灾害：前端按实时事件坐标放置，没有事件时用下面的兜底
    "CON": ("frontier", "最近一次暴力事件的位置；没有事件时放在离对手最近的国土"),
    "CLIM": ("label", "最近一次气象事件的位置；没有事件时为示意"),
    "HAZ": ("label", "最近一次灾害事件的位置；没有事件时为示意"),
}


def fetch(cache: Path, key: str) -> Path:
    cache.mkdir(parents=True, exist_ok=True)
    p = cache / URLS[key].rsplit("/", 1)[1]
    if not p.exists():
        urllib.request.urlretrieve(URLS[key], p)
    return p


def clean(g):
    """修正横跨 180° 经线的多边形部件（俄罗斯东端、斐济等）：展开到 0–360° 再切回 ±180° 两半，
    否则这些部件的外包矩形会「包住」大半个地球，把别国的城市算进来"""
    from shapely.affinity import translate
    from shapely.geometry import MultiPolygon, Polygon, box
    from shapely.ops import unary_union
    parts = list(g.geoms) if g.geom_type == "MultiPolygon" else [g]
    out = []
    for q in parts:
        if q.bounds[2] - q.bounds[0] < 180:
            out.append(q)
            continue
        ring = [((x + 360) if x < 0 else x, y) for x, y in q.exterior.coords]
        u = Polygon(ring).buffer(0)
        out.append(u.intersection(box(-180, -90, 180, 90)))
        out.append(translate(u.intersection(box(180, -90, 540, 90)), -360))
    return unary_union([o for o in out if not o.is_empty])


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path("/tmp/geosponge-geo"))
    a = ap.parse_args(argv)
    geo = json.loads((STATIC / "data" / "countries.geojson").read_text())
    feats = [f for f in geo["features"] if f["properties"].get("iso3")]
    shapes = [clean(shape(f["geometry"])) for f in feats]
    isos = [f["properties"]["iso3"] for f in feats]
    tree = STRtree(shapes)

    def country_of(lat, lng, tol=0.6):
        p = Point(lng, lat)
        for k in tree.query(p):
            if shapes[k].contains(p):
                return isos[k]
        k = tree.nearest(p)          # 110m 国界较粗，海岸边的港口会落在海里
        return isos[k] if shapes[k].distance(p) < tol else None


    bucket = {iso: {"cities": [], "ports": [], "fossil": [], "hydro": [], "nuclear": []} for iso in isos}
    for f in json.loads(fetch(a.cache, "places").read_text())["features"]:
        q = f["properties"]
        iso = country_of(q["latitude"], q["longitude"], 0.3)
        if iso:
            bucket[iso]["cities"].append({"lat": q["latitude"], "lng": q["longitude"], "name": q["name"], "pop": q["pop_max"] or 0,
                                          "cap": q["adm0cap"] == 1, "world": q["worldcity"] == 1, "src": "ne_places"})
    for f in json.loads(fetch(a.cache, "ports").read_text())["features"]:
        lng, lat = f["geometry"]["coordinates"]
        iso = country_of(lat, lng, 0.35)
        if iso:
            bucket[iso]["ports"].append({"lat": lat, "lng": lng, "name": f["properties"]["name"], "rank": f["properties"]["scalerank"], "src": "ne_ports"})
    with fetch(a.cache, "power").open(encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            fuel = r["primary_fuel"]
            kind = "fossil" if fuel in ("Oil", "Gas", "Coal") else "hydro" if fuel == "Hydro" else "nuclear" if fuel == "Nuclear" else None
            iso = r["country"]
            if kind and iso in bucket:
                bucket[iso][kind].append({"lat": float(r["latitude"]), "lng": float(r["longitude"]), "name": r["name"],
                                          "mw": float(r["capacity_mw"] or 0), "src": "wri_power"})
    rivals = {}
    for x, y, typ, s, *_ in links_mod.LINKS:
        if typ == "rivalry":
            for p, q in ((x, y), (y, x)):
                if s > rivals.get(p, (None, 0))[1]:
                    rivals[p] = (q, s)

    out = {}
    for f, shp in zip(feats, shapes):
        iso = f["properties"]["iso3"]
        b = bucket[iso]
        label = {"lat": f["properties"]["lat"], "lng": f["properties"]["lng"], "name": f["properties"].get("name_zh", iso), "src": "label"}
        rp = shp.representative_point()
        if not shp.contains(Point(label["lng"], label["lat"])):
            label.update(lat=round(rp.y, 3), lng=round(rp.x, 3))
        cities = sorted(b["cities"], key=lambda c: -c["pop"])
        capital = next((c for c in cities if c["cap"]), None)
        big = cities[0] if cities else None
        fin = next((c for c in cities if c["world"]), None) or big
        city2 = next((c for c in cities[1:] if c is not capital), None)
        periph = None
        if capital and len(cities) > 2:
            top = [c for c in cities[:40] if c["pop"] >= 300_000] or cities[:12]
            periph = max(top, key=lambda c: km((c["lat"], c["lng"]), (capital["lat"], capital["lng"])))
            if km((periph["lat"], periph["lng"]), (capital["lat"], capital["lng"])) < 150:
                periph = None
        # Natural Earth 港口没有吞吐量，用「港口附近 60 公里内最大城市的人口」排序，近似港口重要性
        for p in b["ports"]:
            p["near"] = max((c["pop"] for c in cities if km((p["lat"], p["lng"]), (c["lat"], c["lng"])) < 60), default=0)
        ports = sorted(b["ports"], key=lambda p: (-p["near"], p["rank"]))
        biggest = lambda xs: max(xs, key=lambda x: x["mw"]) if xs else None
        frontier = None
        if iso in rivals:
            ri = rivals[iso][0]
            if ri in isos:
                other = shapes[isos.index(ri)]
                from shapely.ops import nearest_points
                p1, _ = nearest_points(shp, other)
                frontier = {"lat": round(p1.y, 3), "lng": round(p1.x, 3), "name": f"面向{ri}的前沿", "src": "frontier"}
        ctr = (label["lat"], label["lng"])
        chk = min(({"lat": la, "lng": lo, "name": n, "src": "chokepoint"} for n, la, lo in CHOKEPOINTS), key=lambda c: km(ctr, (c["lat"], c["lng"])))
        if km(ctr, (chk["lat"], chk["lng"])) > 2500:   # 附近没有要道：用本国最大港口（出海口）代替
            chk = ports[0] if ports else None
        pick = {
            "capital": capital, "bigcity": big, "fincenter": fin, "city2": city2, "periphery": periph,
            "port": ports[0] if ports else None, "port2": ports[1] if len(ports) > 1 else (ports[0] if ports else None),
            "fossil": biggest(b["fossil"]), "hydro": biggest(b["hydro"]), "nuclear": biggest(b["nuclear"]),
            "frontier": frontier, "chokepoint": chk, "label": None,
        }
        places, idx, nodes = [], {}, {}
        for code, (kind, why) in RULES.items():
            pl, exact = pick.get(kind), True
            if pl is None:                      # 没有对应数据：先退到首都，再退到国家标注点，界面标「位置为示意」
                exact = False
                pl = capital or label
            key = (round(pl["lat"], 3), round(pl["lng"], 3), pl["name"])
            if key not in idx:
                idx[key] = len(places)
                places.append([key[0], key[1], pl["name"], pl["src"]])
            nodes[code] = [idx[key], 1 if exact and kind != "label" else 0]
        out[iso] = {"places": places, "nodes": nodes}
    doc = {"schema": "geosponge.places/1", "sources": SOURCES,
           "rules": {c: {"kind": k, "why": w} for c, (k, w) in RULES.items()}, "countries": out}
    (STATIC / "data" / "places.json").write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")))
    exact = sum(v[1] for c in out.values() for v in c["nodes"].values())
    total = sum(len(c["nodes"]) for c in out.values())
    print(f"{len(out)} 个国家，{total} 个节点，其中 {exact} 个有确切地点（{exact / total:.0%}）")


if __name__ == "__main__":
    main()
