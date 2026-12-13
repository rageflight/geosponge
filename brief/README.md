# 此刻地球影响链（首页原型）

把 GeoSponge 换个讲法：不是“预测冲突的模型”，而是“地球的实时新闻台 + 影响链路图”。三层：

1. **现在哪里出了事**（免费）：按影响分排序的事件流，地图上亮点。
2. **它会波及谁**（付费）：每件事沿能源、航运、贸易、金融的传导链，每跳标强度、置信度、事实/推断/判断。
3. **接下来盯什么**（付费）：热点的 7 天、30 天升级概率区间（写明“升级”定义）和 2–3 个恶化信号。

## 3D 地球版（默认首页）

用原展示层（`web/`）的管状因素网地球：点一件事，冲击亮光沿影响链逐跳飞行，到达的节点被顶起；没有 WebGL 时自动换 2D 画法。

```bash
python -m geosponge.brief.build_globe                 # 打包成单文件 brief/out/globe.html
# 或：cp geosponge/brief/events_2026-12-13.json geosponge/web/static/data/brief.json && python -m geosponge.web serve
```

事件 JSON 里每个链节点的 `iso` + `code` 指定它挂在哪个国家的哪个因素节点上（位置来自 web/static/data/places.json）。

## 平面版运行

```bash
# 在放 geosponge 文件夹的上一级目录
python -m geosponge.brief.build                       # 读 events_2026-12-13.json
python -m geosponge.brief.build 我的事件.json out.html  # 换数据
open geosponge/brief/out/index.html                    # 单文件，双击即可打开，无需 WebGL
```

## 文件

- `events_YYYY-MM-DD.json`：事件快照。字段：`factors`（影响分六因子）、`chain`（影响链节点，`from` 指分叉起点，`s` 强度 0–1，`c` 置信度，`t` 事实/推断/判断）、`outlook`（升级定义、`p7`/`p30` 区间、`signals`）。
- `template.html`：页面；`build.py` 把事件和简化国界内联成单文件。

## 现状和下一步（如实说明）

- 2026-12-13 版是人工整理的真实事件快照，每条带原始链接；影响分因子、传导强度、升级概率都是人工占位值，**未经回测**。
- 接实时：`ingest` 输出的 `var/out/web_events.json` → 按 family 和要道套用 `phase1/transmission_rules.csv`（T1–T6）生成影响链 → 写成本格式。第 3 层的概率改从 `model/` 统计层读取，只对有回测的目标给数。
