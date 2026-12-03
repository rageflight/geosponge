"""离线测试：用小样本账本和事件快照跑 build，检查输出结构。

运行（在 geosponge 的上一级目录）：python -m pytest geosponge/web/tests -q
"""
from __future__ import annotations

import json
from pathlib import Path

from geosponge.web import build as B

PHASE1 = B.GEOSPONGE_DIR / "phase1"


def _ledger(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    rows = []
    for run, p in (("20261001T000000Z", 0.1), ("20261101T000000Z", 0.8)):     # 只应取最新一批
        common = dict(run_id=run, issued_at="2026-11-01T00:00:00+00:00", issue_month="2026-10",
                      data_cutoff="2026-09", model="ens", model_version="0.1", claim_type="模型推断")
        rows.append({**common, "target": "T02_conflict_12m", "iso3": "UKR", "p": p, "classes": None})
        rows.append({**common, "target": "T05_intensity_3m", "iso3": "UKR", "p": [0.1, 0.1, 0.2, 0.3, 0.3],
                     "classes": ["0", "1–24", "25–99", "100–999", "≥1000"]})
        rows.append({**common, "target": "T11_onesided_12m", "iso3": "UKR", "p": 0.5, "classes": None})
    path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows), encoding="utf-8")


def _snapshot(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ev = dict(cluster_id=1, family="violence", country_iso3="UKR", actor1_iso3="RUS", actor2_iso3="UKR",
              lat=48.0, lon=37.8, first_seen="2026-12-01 10:00:00", last_seen="2026-12-01 12:00:00",
              title="t", sources="gdelt", n_records=3, n_outlets=3, fatalities=None, cameo_code="190",
              severity=-1.0, actor_weight=0.9, geo_criticality=1.0, credibility=0.6, time_decay=0.9,
              anomaly=1.2, impact=0.58, chokepoint=None, url="https://example.com/a")
    hidden = {**ev, "cluster_id": 2, "family": "domestic_security"}
    snap = dict(as_of="2026-12-01 12:00:00", generated_at="2026-12-01 12:01:00", attribution="GDELT",
                label="模型推断", sources=[],
                node_shocks=[dict(iso3="UKR", counterpart_iso3="RUS", node="CON", shock=0.4, n_clusters=1, top_cluster_id=1),
                             dict(iso3="UKR", counterpart_iso3="RUS", node="UNR", shock=-0.2, n_clusters=1, top_cluster_id=1)],
                top_events=[ev, hidden])
    path.write_text(json.dumps(snap, ensure_ascii=False), encoding="utf-8")


def test_build(tmp_path):
    var = tmp_path / "var"
    _ledger(var / "model" / "ledger" / "forecasts.jsonl")
    _snapshot(var / "out" / "snapshot.json")
    out = B.build(out=tmp_path / "live.json", var=var, phase1=PHASE1)
    d = json.loads(out.read_text(encoding="utf-8"))
    assert d["status"]["forecast"]["run_id"] == "20261101T000000Z"
    ukr = next(c for c in d["countries"] if c["iso3"] == "UKR")
    assert ukr["p"]["T02_conflict_12m"] == 0.8
    # CON = 五级期望等级 / 4 = (0.1 + 0.4 + 0.9 + 1.2) / 4
    assert abs(ukr["x"]["CON"] - 0.65) < 1e-6
    assert ukr["x"]["LEG"] == -0.4 and ukr["x"]["UNR"] == -0.2
    assert [e["id"] for e in d["events"]] == ["1"]          # 国内治安类不上地球
    assert d["dyads"][0]["a"] == "RUS" and d["dyads"][0]["b"] == "UKR"
    assert d["network"]["nodes"] and d["network"]["edges"]
    codes = {n["code"] for n in d["network"]["nodes"]}
    assert all(e["s"] in codes and e["t"] in codes for e in d["network"]["edges"])


def test_build_without_data(tmp_path):
    out = B.build(out=tmp_path / "live.json", var=tmp_path / "nothing", phase1=PHASE1)
    d = json.loads(out.read_text(encoding="utf-8"))
    assert d["status"]["forecast"] is None and d["status"]["events"] is None
    assert d["events"] == [] and len(d["countries"]) > 150


def test_places_cover_all_countries_and_factors():
    """每个国家、每个因素都要有位置；没有确切地点的要标成示意"""
    import csv
    doc = json.loads((B.STATIC / "data" / "places.json").read_text())
    geo = json.loads((B.STATIC / "data" / "countries.geojson").read_text())
    isos = {f["properties"].get("iso3") for f in geo["features"]} - {None, "ATA"}
    assert isos <= set(doc["countries"])
    nodes = B.GEOSPONGE_DIR / "phase1" / "nodes.csv"
    if nodes.exists():
        codes = {r["code"] for r in csv.DictReader(nodes.open(encoding="utf-8-sig"))}
        assert codes <= set(doc["rules"]), codes - set(doc["rules"])
    for c in doc["countries"].values():
        for pi, exact in c["nodes"].values():
            lat, lng, name, src = c["places"][pi]
            assert -90 <= lat <= 90 and -180 <= lng <= 180 and src in doc["sources"]
