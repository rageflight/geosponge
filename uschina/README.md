# 中美博弈专题（GeoSponge 分支）

只看中美两国，覆盖科技、金融、军事、能源、经济、政治、资源七个领域。全球版不受影响。

## 运行

```bash
# 在 uschina 文件夹的上一级目录
python -m uschina.build                  # 生成 uschina/out/index.html，双击打开
python -m unittest uschina.tests.test_build
```

只用 Python 标准库。

## 文件

- `data_2026-12-22.json`：数据快照。`domains` 是七个领域的打分、事实和来源；`nodes` 对应 `phase1/nodes.csv` 的因素代码；`chain` 是行动和反制；`scenarios` 是 2027 年底前的四种情景；`presets` 是重复博弈演示的参数。
- `forecasts.csv`：预测账本。到期后填 `outcome`（1 或 0）和 `brier`（(p/100 − outcome)²），不改原概率。
- `build.py`：校验、算筹码分、做敏感性分析、打包网页。
- `template.html`：页面。

## 方法

- 筹码分 = 打得疼 × 躲不开 × 用得起，各 0–5，归一到 0–100。敏感性：每项随机加减 1 分，重算两万次，取 90% 范围。
- 休战演示：严厉触发策略下，守约条件是 δ ≥ g ÷ (g + L)。

## 局限

- 打分、情景概率、预测概率、博弈参数都是主观判断，未经回测。
- 部分事实是二手转引，商用前需回到原始文件核对，并逐个来源确认许可。
- 还没接入 FCM 引擎和统计层。
