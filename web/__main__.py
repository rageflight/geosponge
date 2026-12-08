"""命令行入口（在 geosponge 文件夹的上一级目录运行）：

    python -m geosponge.web build            # 汇总各层输出 → web/static/data/live.json
    python -m geosponge.web serve            # 每 60 秒重建一次并在 http://localhost:8765 提供页面
    python -m geosponge.web serve --port 9000 --refresh 30
"""
from __future__ import annotations

import argparse
import functools
import http.server
import logging
import threading
import time
import webbrowser

from .build import STATIC, build, var_dir

log = logging.getLogger("geosponge.web")


def _rebuild_loop(every: int) -> None:
    while True:
        time.sleep(every)
        try:
            build()
        except Exception as e:  # 数据暂时写到一半等情况，下一轮再试
            log.warning("重建失败：%s", e)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(prog="python -m geosponge.web")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("build", help="生成 web/static/data/live.json")
    sv = sub.add_parser("serve", help="本地查看，定时重建数据")
    sv.add_argument("--port", type=int, default=8765)
    sv.add_argument("--refresh", type=int, default=60, help="重建间隔（秒），0 = 不重建")
    sv.add_argument("--no-open", action="store_true", help="不自动打开浏览器")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")

    path = build()
    log.info("已生成 %s（数据目录 %s）", path, var_dir())
    if a.cmd == "build":
        return
    if a.refresh > 0:
        threading.Thread(target=_rebuild_loop, args=(a.refresh,), daemon=True).start()
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(STATIC))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", a.port), handler)
    url = f"http://localhost:{a.port}/"
    log.info("打开 %s （Ctrl-C 停止）", url)
    if not a.no_open:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
