# 海外仓小包装黑茶的需求替代与试配复核

业务资料均为合成记录。表头字段及跨表引用见 `fixtures/format.json`。

## 数据说明

week 为海外仓相对周，负数是上季周，表内 SKUs 可重复用但不同版本仅在 market 对应生效周才可用。case_units 是该市场当前外箱配置。order 记录首选及实际发货，refund_week 仅在相应周起可知，发货周后的两个完整周用来核对退货，未满窗口标为待观察。visible_oos_hours 表示可在商城看到缺货信息的小时，不含关店时段。
促销按批号锁库存，confirmed 没有取消事由时仍锁定，proposed 只用于预案。allowed_substitute 仅为合同兼容条件，实际转化需要观察支持。跨仓按整箱及目的地上架可用周核算，已到仓和可用于某市场分别记录。
weekly-stock 是各商城在周初当时可知的可供量，不能替代实物调拨库存。closed 时段没有可用的销售观察，即使仓里有货。商城观测小时只涵盖对外展示的子时段，订单台账也含同周其他时间的履约。label-clearances 分批、按目的市场记录本期已取得或尚未取得的贴标状态。当期预告到期而未有 cleared 的事实不能自动作为可发。

CSV 使用 UTF-8、逗号分隔，无引号与内嵌换行。未提供的字段是空字符串，作为关系值的 `-` 表示不适用。多值字段用竖线分隔，数值和日期单位见业务约定。

## 资料检查

使用 Node.js 22.23.4，依赖仅为 Node.js 标准库。运行 `npm ci --ignore-scripts --offline` 准备工作区。

运行 `npm run check:materials` 检查合成交接资料的字段与记录引用。运行 `npm test` 检查交接资料的读取和校验。

## 需求分析与整箱试配工具

工具只使用 Node.js 标准库，入口为 `bin/tea-plan.mjs`，核心逻辑在 `src/`：

- `src/products.mjs`：SKU/版次的市场生效区间、当地替代合同与箱规。
- `src/demand.mjs`：把订单拆成“本来想买 / 实际收到 / 实际退款”，判定可售、可见缺货、closed 与无可见性窗口，输出首选需求区间、替代方向和不能识别方向的原因。
- `src/review.mjs`：按周回看、退货两个完整周观察期、净履约核对、下一周录入后的量/版次纠正、促销错发退款核验。
- `src/allocate.mjs`：批号、confirmed/proposed/cancelled 促销、贴标状态、整箱、路线窗口、跨市场共享批和替代组联合试配。
- `src/io.mjs`：复制可写工作副本、按 `format.json` 追加或 upsert 新周记录并复检引用。
- `src/report.mjs`：JSON 报告与中文 Markdown 解释报告。

### 常用命令

```bash
# 校验资料和业务约束
npm run check:materials
node bin/tea-plan.mjs validate

# 全量 Markdown / JSON 报告
npm run report
npm run report:json

# 直接查看 JSON 需求预测、回看、试配或纠正
node bin/tea-plan.mjs demand --target-week 6 --as-of 6
node bin/tea-plan.mjs backtest --as-of 6
node bin/tea-plan.mjs trial --target-week 6 --as-of 6 --ship-week 5 --scenario high
node bin/tea-plan.mjs cases --target-week 6 --as-of 6
node bin/tea-plan.mjs review --week 5 --as-of 6
node bin/tea-plan.mjs promo-refunds --as-of 6
```

`--data <目录>` 可指向任何符合 `fixtures/format.json` 的工作副本；默认读取 `fixtures/`。

### 每周反复录入

不要直接改只读样例。先复制工作副本：

```bash
npm run init:workdata
# 等价于 node bin/tea-plan.mjs init --dir workdata
```

按 `examples/intake-week6.json` 的结构准备新周数据，可一次写入 `commerce`、`exposures`、`weekly-stock` 等多张表：

```bash
node bin/tea-plan.mjs enter --data workdata --file examples/intake-week6.json
node bin/tea-plan.mjs report --data workdata --target-week 7 --as-of 6
node bin/tea-plan.mjs review --data workdata --week 6 --as-of 8
```

录入规则：

- 新主键默认追加；已存在主键需显式使用 `"op": "upsert"` 或 `"op": "update"`。
- 写入后会按 `format.json` 重新检查表头、字段数和跨表引用，并运行业务校验。
- CSV 仍保持无引号、无内嵌换行、无逗号；多值用 `|`。
- `examples/correct-version-error.json` 演示把 DE 第 6 周 T1 错录成 `v1` 后，纠正报告如何指出应为 `v2`。
- `examples/refund-promo-misship.json` 演示把退款原因标为 `promo_misship:P1`；它会进入预测/净履约核验，但不会释放促销锁定。
- `examples/cancel-p2-release.json` 演示只有把促销状态改成 `cancelled` 后，对应锁定箱才重新可调。

### 关键业务口径

1. **身份不按实发 SKU 混淆**：首选需求看 `commerce.requested`，实际履约看 `shipped + version`，实际退款看有 `refund_week` 的同一订单行；退款商品是实发的替代品/版本，而不是顾客最初 requested 的包装。
2. **复用 SKU 的版次**：同一 `sku + market` 按 `from_week` 形成区间，新版生效周的前一周是旧版终点。例如 DE T1 第 5 周起必须是 `v2/90g`，FR T1 第 6 周仍是 `v1/120g`，第 7 周才是 `v2`。
3. **不补造不可见窗口**：`available_hours=0`、`visible_oos_hours=0`、`observed_sessions=0` 且 `weekly-stock.window=closed` 的单元标为 `closed_no_observation`；预测和评分都跳过，不把它当成零需求。
4. **预测区间可审计**：使用目标周之前的可见周，输出 P25 形式下界、观察请求量、session/hour 证据、P75 上界、使用周和排除周。它是计划区间，不是统计置信区间。
5. **替代方向需要配对证据**：当地合同只说明“允许”；只有存在 `requested=A, shipped=B` 的订单才把方向标为 `identified`。合同允许但没有配对订单时，输出“无法识别替代方向”的具体原因，也不会在试配中自动使用该方向。
6. **退货观察期**：发货周为 `w` 时，`asOf >= w+2` 才标为成熟并核对净履约；否则保留 `return_window_open`/待观察。point-in-time 回看中的预测只使用目标周之前和当时 `known_week <= targetWeek` 的期初期可供量。
7. **整箱与联合试配**：按市场箱规把单位转成整箱；同一市场的 `T1+T2` 或 `T1+T3` 组成替代组，共享批号在不同市场间的分配会一起扣减。试配不是每个 SKU 单独给一个互不相干的补货数。
8. **锁定与人工批准**：`confirmed` 促销/样品按原批号锁定，触及的整箱在 `cases` 命令中标为 `adjustable:false`；`proposed` 不锁定。所有跨仓建议都只是 `needs_manual_approval`，不会被当成已执行调拨。
9. **贴标不提前脑补**：`awaiting`/`delayed` 且没有新的 `cleared` 记录时，只能给条件性最早周，不能视为确定可发。L1 在样例中第 6 周确定可发 DE；FR 最新事实是 F3 `delayed` 到第 7 周，且 FR T1 v2 也在第 7 周生效，因此只输出第 7 周条件选项。
10. **退款不取消承诺**：促销错发退款用于核验预测和净履约责任，但 confirmed 促销/样品仍锁定；只有 promos 状态成为 `cancelled/canceled` 才释放对应箱。

### 库管与商品团队入口

```bash
# 库管：查看第6周哪些箱被 P1/P2 锁死，哪些只是建议箱
node bin/tea-plan.mjs cases --target-week 6 --as-of 6

# 商品团队：查看首选/替代拆分、替代退款率、未知方向和排除窗口
node bin/tea-plan.mjs demand --target-week 6 --as-of 6 --format markdown

# 录入第6周真实销售后：查看哪些市场要调量、哪个版本要纠正
node bin/tea-plan.mjs review --data workdata --week 6 --as-of 8
```

生成的 `reports/latest.md` 可直接给业务团队阅读，`reports/latest.json` 可供后续表格、BI 或内部页面读取。

