"""中美博弈专题：把数据快照和预测账本打包成单文件网页。

用法（在 uschina 的上一级目录）：
    python -m uschina.build                  # 生成 uschina/out/index.html
    python -m uschina.build 数据.json 输出.html
"""
import csv
import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).parent
DRAWS = 20000


def score(v):
    """筹码分 = 打得疼 × 躲不开 × 用得起，各 0–5，归一到 0–100。"""
    return v[0] * v[1] * v[2] / 125 * 100


def net(d, u=None, c=None):
    """正数表示美国占优，负数表示中国占优。"""
    return score(u or d["us"]) - score(c or d["cn"])


def quantile(xs, q):
    return sorted(xs)[min(len(xs) - 1, int(q * len(xs)))]


def sensitivity(domains, seed=20261222):
    """每个打分随机加减 1 分，看结论是否翻转。"""
    rng = random.Random(seed)
    jitter = lambda v: [min(5, max(0, x + rng.choice((-1, 0, 1)))) for x in v]
    per = {d["id"]: [] for d in domains}
    total = []
    for _ in range(DRAWS):
        nets = {d["id"]: net(d, jitter(d["us"]), jitter(d["cn"])) for d in domains}
        for k, v in nets.items():
            per[k].append(v)
        total.append(sum(nets.values()) / len(nets))

    def summary(xs):
        return {"lo": quantile(xs, .05), "hi": quantile(xs, .95), "pUS": sum(x > 0 for x in xs) / len(xs)}

    return {k: summary(v) for k, v in per.items()}, summary(total)


def validate(data, forecasts):
    cited = [s for d in data["domains"] for f in d["facts"] for s in f[1]]
    cited += [s for c in data["chain"] for s in c["s"]] + [c[2] for c in data["calendar"]]
    missing = set(cited) - set(data["sources"])
    if missing:
        raise ValueError(f"缺少来源：{missing}")
    if sum(s["p"] for s in data["scenarios"]) != 100:
        raise ValueError("情景概率之和必须是 100")
    for r in data["scenarios"] + forecasts:
        if not float(r["lo"]) <= float(r["p"]) <= float(r["hi"]):
            raise ValueError(f"区间不包含中心值：{r}")


def build(src, out):
    data = json.loads(Path(src).read_text(encoding="utf-8"))
    with open(HERE / "forecasts.csv", encoding="utf-8", newline="") as f:
        forecasts = list(csv.DictReader(f))
    validate(data, forecasts)
    per, total = sensitivity(data["domains"])
    for d in data["domains"]:
        d.update(per[d["id"]], usScore=score(d["us"]), cnScore=score(d["cn"]), net=net(d))
    data["total"] = {"net": sum(d["net"] for d in data["domains"]) / len(data["domains"]), **total}
    data["forecasts"] = forecasts
    blob = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")
    html = (HERE / "template.html").read_text(encoding="utf-8").replace("/*DATA*/null", blob)
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    Path(out).write_text(html, encoding="utf-8")
    return data


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else HERE / "data_2026-12-22.json"
    out = sys.argv[2] if len(sys.argv) > 2 else HERE / "out" / "index.html"
    result = build(src, out)
    for d in result["domains"]:
        print(f"{d['name']}  美 {d['usScore']:.0f}  中 {d['cnScore']:.0f}  净 {d['net']:+.0f}  "
              f"[{d['lo']:+.0f}, {d['hi']:+.0f}]  美国占优比例 {d['pUS']:.0%}")
    t = result["total"]
    print(f"合计净值 {t['net']:+.1f}  [{t['lo']:+.1f}, {t['hi']:+.1f}]  美国占优比例 {t['pUS']:.0%}\n已生成 {out}")
