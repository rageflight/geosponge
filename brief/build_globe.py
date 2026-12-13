"""把“此刻”首页做成一个单文件：原展示层的 3D 地球（管状因素网、冲击飞行、无 WebGL 时 2D 回退）
加上事件 → 影响链 → 观察信号三层。

用法（在放 geosponge 文件夹的上一级目录运行）：
    python -m geosponge.brief.build_globe [事件 JSON] [输出 HTML]
默认读 geosponge/brief/events_2026-12-13.json，输出 geosponge/brief/out/globe.html。

也可以不打包：把事件 JSON 复制成 web/static/data/brief.json，再 `python -m geosponge.web serve`，
页面检测到 brief.json 就自动进入“此刻”模式。
"""
import json
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
WEB = HERE.parent / "web"
STATIC = WEB / "static"

SEARCH = ("一张实时地缘事件首页：发光的 3D 地球上罩着管状的因素网络，当前最重要的全球事件按影响分排序。"
          "点开一件事，冲击亮光沿能源、航运、贸易、金融一跳一跳飞到受影响的地方，每跳标强弱和置信度，"
          "旁边给出 7 天和 30 天升级概率区间和观察信号。类似态势屏或指挥中心大屏。")


def _safe(text: str) -> str:
    return text.replace("</script", "<\\/script").replace("<!--", "<\\!--")


def main() -> None:
    sys.path.insert(0, str(HERE.parent.parent))
    from geosponge.web import build as web_build  # noqa: E402

    events = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "events_2026-12-13.json"
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / "out" / "globe.html"
    with tempfile.TemporaryDirectory() as tmp:
        live = Path(tmp) / "live.json"
        # 用空的数据目录：此刻模式的事件和节点状态全部来自事件 JSON
        web_build.build(out=live, var=Path(tmp) / "var")
        inline = {
            "data/live.json": json.loads(live.read_text(encoding="utf-8")),
            "data/countries.json": json.loads((STATIC / "data" / "countries.json").read_text(encoding="utf-8")),
            "data/places.json": json.loads((STATIC / "data" / "places.json").read_text(encoding="utf-8")),
            "data/brief.json": json.loads(events.read_text(encoding="utf-8")),
        }
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    css = (STATIC / "style.css").read_text(encoding="utf-8")
    js = lambda name: _safe((STATIC / name).read_text(encoding="utf-8"))
    data = _safe(json.dumps(inline, ensure_ascii=False, separators=(",", ":")))
    html = html.replace("<title>GeoSponge 张力地球</title>",
                        f'<title>此刻地球影响链</title>\n<meta name="claude:search" content="{SEARCH}">')
    html = html.replace('<link rel="stylesheet" href="style.css">', f"<style>\n{css}\n</style>")
    html = html.replace("GeoSponge <span>张力地球</span>", "GeoSponge <span>此刻</span>")
    html = html.replace('<script src="vendor/globe-three.min.js"></script>',
                        f"<script>window.__GS_INLINE={data};</script>\n<script>{js('vendor/globe-three.min.js')}</script>")
    html = html.replace('<script src="flat2d.js"></script>', f"<script>{js('flat2d.js')}</script>")
    html = html.replace('<script src="app.js"></script>', f"<script>{js('app.js')}</script>")
    assert 'src="' not in html.split("<!--GS-BODY-END-->")[1], "还有没内联的脚本"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    print(f"写出 {out}（{out.stat().st_size // 1024} KB）")


if __name__ == "__main__":
    main()
