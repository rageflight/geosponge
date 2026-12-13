"""把事件快照和国界数据内联进单文件首页。

用法（在放 geosponge 文件夹的上一级目录运行）：
    python -m geosponge.brief.build [事件 JSON 路径] [输出 HTML 路径]
默认读 geosponge/brief/events_2026-12-13.json，输出 geosponge/brief/out/index.html。
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
COUNTRIES = HERE.parent / "web" / "static" / "data" / "countries.json"


def simplify(geo: dict) -> dict:
    """坐标保留 1 位小数并去掉连续重复点，体积约减半，世界地图尺度下看不出差别。"""
    def ring(r):
        out = []
        for x, y in r:
            p = [round(x, 1), round(y, 1)]
            if not out or out[-1] != p:
                out.append(p)
        return out if len(out) >= 4 else None

    feats = []
    for f in geo["features"]:
        g = f.get("geometry")
        if not g:
            continue
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        new = []
        for poly in polys:
            rings = [r for r in (ring(r) for r in poly) if r]
            if rings:
                new.append(rings)
        if new:
            feats.append({"geometry": {"type": "MultiPolygon", "coordinates": new}})
    return {"features": feats}


def main() -> None:
    events = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "events_2026-12-13.json"
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / "out" / "index.html"
    data = json.loads(events.read_text(encoding="utf-8"))
    geo = simplify(json.loads(COUNTRIES.read_text(encoding="utf-8")))
    html = (HERE / "template.html").read_text(encoding="utf-8")
    dump = lambda o: json.dumps(o, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    html = html.replace("/*EVENTS*/null", dump(data)).replace("/*GEO*/null", dump(geo))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    print(f"写出 {out}（{out.stat().st_size // 1024} KB，{len(data['events'])} 件事）")


if __name__ == "__main__":
    main()
