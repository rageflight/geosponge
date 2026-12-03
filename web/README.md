# GeoSponge 张力地球（展示层 v0.1）

一个可缩放的 3D 地球，把三层已有输出画在一起：

| 层 | 画在哪里 | 数据来源 | 标注 |
|---|---|---|---|
| 冲突概率 | 国土颜色、右侧面板 | 统计层最新一批预测（`var/model/ledger/forecasts.jsonl`） | 模型推断，附回测成绩 |
| 实时事件 | 光点、波纹、事件列表 | 抓取管道公开快照（`var/out/snapshot.json`） | 事实（据报道）；影响分为模型推断 |
| 因素网 | 罩在地球上的管状网络 | `phase1/` 的因素、权重矩阵、休眠连线、传导规则 | 权重为专家初值（主观） |

## 运行（Mac，Python 3.14，只用标准库）

```bash
cd ~/Documents/GeoSponge           # geosponge 文件夹的上一级
python -m geosponge.web serve      # 生成数据，打开 http://localhost:8765 ，每 60 秒重建一次
python -m geosponge.web build      # 只生成 web/static/data/live.json
python -m pytest geosponge/web/tests -q
```

抓取管道（`python -m geosponge.ingest run`）和统计层（`python -m geosponge.model issue`）在别的终端照常跑，
页面每分钟读一次新数据。数据目录跟其他模块一样可用 `GEOSPONGE_DATA` 改。

## 因素网怎么画

- **节点 = 因素 × 地点**：每块国土上铺 42 个因素节点（位置在 `static/data/sites.json`，在国土内均匀撒点）。
- **管子**：颜色 = 源因素所属的类别（7 类，可在左侧开关），粗细 = 有效耦合 |w|·(0.35 + 0.65·活跃度)。
  脉冲沿管子从源因素流向目标因素，只在真正被拉动的管子上出现。
- **连线种类**：国内按权重矩阵（138 条）；相邻国家之间同一因素相连（空间连续），并按传导规则 T1 把冲突连到邻国的动荡和人口流动；
  同盟、敌对、制裁（`links.py`，人工整理）；实时事件把两国的对应因素连起来。
- **拉扯**：弹簧模拟。耦合越强，静止长度越短，节点互相拉近；节点被锚在自己的地理位置附近。
- **肿胀**：节点活跃度把它往外顶，弹簧把周围节点一起拽上去，热点处网就鼓起来；起伏频率随国家紧张度加快。
- **休眠连线**：按 `phase1/dormant_edges.csv` 的阈值判断，越过阈值时延迟一两秒「啪」地接通并闪光。
- **缩放**：远看只留强耦合的主干和热点，拉近展开全部连线并显示每个节点的因素名。
- **点事件**：从事件所在国的对应因素出发，按权重沿网络展开四步，逐段点亮，面板列出路径。这是解释用的示意，不是推演结果。

### 节点数值从哪来（如实说明）

第 2 期 FCM 引擎还没上线，所以现在节点值是拼出来的：
- 冲突烈度 CON = 统计层五级烈度分布的期望等级 / 4；政权稳定 LEG = −0.8 × 针对平民暴力概率；
- 其余因素 = 抓取管道最新一期的节点冲击（按对方国家加总，截到 ±1）；
- 活跃度再加上国家紧张度（0.75 × 12 个月冲突概率 + 事件冲击总量）和附近事件的空间场。

引擎上线后，`build.py` 的 `country_state` 改为读引擎状态即可，前端不用动。

## 文件

```
web/
  __main__.py      build / serve 命令
  build.py         汇总各层输出 → static/data/live.json（schema geosponge.web/1）
  links.py         同盟、敌对、制裁关系（带事实/推断标注）
  static/
    index.html  style.css  app.js
    vendor/globe-three.min.js   globe.gl 2.46.2 + three 0.187.0 本地打包（MIT），不依赖 CDN
    data/countries.geojson      Natural Earth 110m（公有领域），加了 ISO3、中文名、标注点；克里米亚按联合国立场划归乌克兰
    data/sites.json             每国 42 个因素节点的位置
  tests/test_build.py
```

`static/data/live.json` 是生成物，不进仓库。

## 已知局限和下一步

- 节点按国家撒点，不是按 H3 网格或要道、产区锚点；国家降为汇总层是下一步。
- 跨国长边很多时远看仍像毛线团；下一步离线做边捆绑（FDEB）只画主干，细枝改成粒子流。
- 肿胀现在只是活跃度，以后换成「接近失稳」的指标（临界减速），由引擎给出。
- 贸易、资源流向待接 BACI 后加入（现在不放占位数字）。
- v0.4 因素里没有单独的「运输/物流」和「汇率/货币」节点，气象→农业→贸易→运输→货币这类链条只能部分体现
  （CLIM→FOOD、GFOOD→GLB→TRD、CHK→ENE/FOOD、GLB→FIN），需要因素线程决定是否补节点。
- 手机上能看，但详情面板和图层面板会互相遮挡。
