# 黑茶需求分析与整箱试配报告

- 资料目录：`/workspace/fixtures`
- 信息截止周 asOf：**6**；预测目标周：**6**；试配假定发运周：**6**
- 退货口径：发货周 + 2 为观察截止周；asOf >= week+2 才核对净履约
- 版次口径：同 SKU/market 的版本区间为 from_week 至下一版本 from_week-1

## 1. 首选需求预测：为什么拆成“首选”和“替代”

| 市场 | 渠道 | 本来想买 SKU | 目标生效版本/克数 | 首选需求区间 | 观察期后净需求区间 | 置信 | 时窗 |
|---|---|---:|---|---:|---:|---|---|
| DE | direct | T1 | v2/90g | 38–80 | 26–57 | medium | -5..5，用周 -5,-4,-3,-2,-1,0,1,2,3,4,5 |
| DE | direct | T2 | v1/150g | 54–88 | 37–62 | medium | -5..4，用周 -5,-4,-3,-2,-1,0,1,2,4 |
| FR | partner | T1 | v1/120g | 68–88 | 51–67 | medium | -5..5，用周 -5,-4,-3,-2,-1,0,1,2,5 |
| FR | partner | T3 | v1/170g | 54–84 | 38–61 | medium | -5..3，用周 -5,-4,-3,-2,-1,0,1,2,3 |

### DE/direct/T1 → v2
- 录入订单中本来想买它：**563** 单位；坚持收到本 SKU：296；发出替代：267。
- 可见性证据：充足/近充足周 -4,2,3,5（首选中位数 50.5）；可见缺货周 -5,-4,-3,-2,-1,0,1,2,3,4,5（首选中位数 48）。
- ⚠️ 历史中存在旧克数/版次，目标周已换版；SKU 不变但版次需求需在下一周真实销售后纠正。
- 替代方向 **T1 → T2**：可识别；配对 17 单/267 单位，总体请求占比 0.474，缺货/混合窗口占比 0.557，近充足窗口占比 0.369（严格充足 0）；已知退款 155，净保留 112，保留率 0.419。

### DE/direct/T2 → v1
- 录入订单中本来想买它：**592** 单位；坚持收到本 SKU：592；发出替代：0。
- 可见性证据：充足/近充足周 -4,0,1,2,4（首选中位数 63）；可见缺货周 -5,-4,-3,-2,-1,0,1,2（首选中位数 68.5）。
- 替代方向 **T2 → T1**：无法识别；配对 0 单/0 单位，总体请求占比 0，缺货/混合窗口占比 -，近充足窗口占比 0（严格充足 0）；已知退款 0，净保留 0，保留率 -。
  - 原因：合同允许替代，但时窗内没有“本来想买 A、实际收到 B”的配对订单

### FR/partner/T1 → v1
- 录入订单中本来想买它：**618** 单位；坚持收到本 SKU：359；发出替代：259。
- 可见性证据：充足/近充足周 -3,5（首选中位数 51.5）；可见缺货周 -5,-4,-3,-2,-1,0,1,2（首选中位数 73.5）。
- 第4周已排除且不补销量：weekly-stock 标记 closed。
- 替代方向 **T1 → T3**：可识别；配对 16 单/259 单位，总体请求占比 0.419，缺货/混合窗口占比 0.44，近充足窗口占比 0.37（严格充足 0）；已知退款 141，净保留 118，保留率 0.456。

### FR/partner/T3 → v1
- 录入订单中本来想买它：**590** 单位；坚持收到本 SKU：590；发出替代：0。
- 可见性证据：充足/近充足周 3（首选中位数 24）；可见缺货周 -5,-4,-3,-2,-1,0,1,2,3（首选中位数 71）。
- 替代方向 **T3 → T1**：无法识别；配对 0 单/0 单位，总体请求占比 0，缺货/混合窗口占比 -，近充足窗口占比 0（严格充足 0）；已知退款 0，净保留 0，保留率 -。
  - 原因：合同允许替代，但时窗内没有“本来想买 A、实际收到 B”的配对订单

## 2. 为什么不能只按上周“实发包装”补货

| 周 | 市场 | 渠道 | 首选 | 朴素 shipped 量/箱 | 本来想买量 | 被替代量 | 已知退款 | 修正预测区间 | 高情景整箱 |
|---:|---|---|---|---:|---:|---:|---:|---|---:|
| 5 | DE | direct | T1 | 36/3箱 | 36 | 0 | 0 | 38–80 | 7箱 |
| 5 | FR | partner | T1 | 30/3箱 | 30 | 0 | 0 | 68–88 | 9箱 |

- 最近一个典型缺货替代周是第4周 DE/direct：本来想买 T1 的有 24 单位，24 单位被换包装；当周按实发 SKU 统计为 {"T2":24}。只按这个数字分货会把 T1 判成滞销，但订单首选字段和可见缺货时长给出相反证据。

## 3. 无法识别替代方向的原因

- DE/direct：T2 → T1。合同允许替代，但时窗内没有“本来想买 A、实际收到 B”的配对订单
- FR/partner：T3 → T1。合同允许替代，但时窗内没有“本来想买 A、实际收到 B”的配对订单

## 4. 各周当时可售量回看与退货净履约

- 已评分 38 个市场/渠道/SKU 单元、11 周；首选需求区间覆盖率 0.316。
- 已过两个完整周观察期并核对净履约：36；退货窗口未满：2。

| 周 | 市场 | 渠道 | SKU | 当时可售/窗口 | 预测区间 | 实际首选 | 已知退款 | 实际净履约 | 状态 | 纠正 |
|---:|---|---|---|---|---:|---:|---:|---:|---|---|
| -5 | DE | direct | T1 | v1:期初32/open/known-5 | 0-0 | 79 | 28 | 51 | actual_net_verified | 上调首选需求量 |
| -5 | DE | direct | T2 | v1:期初144/open/known-5 | 0-0 | 93 | 23 | 70 | actual_net_verified | 上调首选需求量 |
| -5 | FR | partner | T1 | v1:期初24/open/known-5 | 0-0 | 79 | 17 | 62 | actual_net_verified | 上调首选需求量 |
| -5 | FR | partner | T3 | v1:期初120/open/known-5 | 0-0 | 81 | 27 | 54 | actual_net_verified | 上调首选需求量 |
| -4 | DE | direct | T1 | v1:期初110/open/known-4 | 79-79 | 53 | 11 | 42 | actual_net_verified | 下调首选需求量 |
| -4 | DE | direct | T2 | v1:期初172/open/known-4 | 93-93 | 68 | 25 | 43 | actual_net_verified | 下调首选需求量 |
| -4 | FR | partner | T1 | v1:期初100/open/known-4 | 79-79 | 68 | 10 | 58 | actual_net_verified | 下调首选需求量 |
| -4 | FR | partner | T3 | v1:期初150/open/known-4 | 81-81 | 78 | 17 | 61 | actual_net_verified | 下调首选需求量 |
| -3 | DE | direct | T1 | v1:期初148/open/known-3 | 53-79 | 73 | 14 | 59 | actual_net_verified | 区间无需调整 |
| -3 | DE | direct | T2 | v1:期初43/open/known-3 | 68-98 | 54 | 17 | 37 | actual_net_verified | 下调首选需求量 |
| -3 | FR | partner | T1 | v1:期初160/open/known-3 | 68-102 | 73 | 19 | 54 | actual_net_verified | 区间无需调整 |
| -3 | FR | partner | T3 | v1:期初188/open/known-3 | 78-82 | 71 | 22 | 49 | actual_net_verified | 下调首选需求量 |
| -2 | DE | direct | T1 | v1:期初112/open/known-2 | 53-92 | 38 | 5 | 33 | actual_net_verified | 下调首选需求量 |
| -2 | DE | direct | T2 | v1:期初90/open/known-2 | 54-98 | 74 | 29 | 45 | actual_net_verified | 区间无需调整 |
| -2 | FR | partner | T1 | v1:期初170/open/known-2 | 68-102 | 68 | 10 | 58 | actual_net_verified | 区间无需调整 |
| -2 | FR | partner | T3 | v1:期初152/open/known-2 | 71-84 | 80 | 20 | 60 | actual_net_verified | 区间无需调整 |
| -1 | DE | direct | T1 | v1:期初184/open/known-1 | 49-78 | 39 | 17 | 22 | actual_net_verified | 下调首选需求量 |
| -1 | DE | direct | T2 | v1:期初128/open/known-1 | 64-85 | 86 | 29 | 57 | actual_net_verified | 上调首选需求量 |
| -1 | FR | partner | T1 | v1:期初210/open/known-1 | 68-93 | 88 | 23 | 65 | actual_net_verified | 区间无需调整 |
| -1 | FR | partner | T3 | v1:期初194/open/known-1 | 76-84 | 70 | 20 | 50 | actual_net_verified | 下调首选需求量 |
| 0 | DE | direct | T1 | v1:期初223/open/known0 | 39-76 | 63 | 20 | 43 | actual_net_verified | 区间无需调整 |
| 0 | DE | direct | T2 | v1:期初208/open/known0 | 68-98 | 63 | 29 | 34 | actual_net_verified | 下调首选需求量 |
| 0 | FR | partner | T1 | v1:期初162/open/known0 | 68-93 | 74 | 20 | 54 | actual_net_verified | 区间无需调整 |
| 0 | FR | partner | T3 | v1:期初209/open/known0 | 71-84 | 54 | 13 | 41 | actual_net_verified | 下调首选需求量 |
| 1 | DE | direct | T1 | v1:期初212/open/known1 | 42-75 | 41 | 14 | 27 | actual_net_verified | 下调首选需求量 |
| 1 | DE | direct | T2 | v1:期初220/open/known1 | 64-93 | 53 | 3 | 50 | actual_net_verified | 下调首选需求量 |
| 1 | FR | partner | T1 | v1:期初201/open/known1 | 69-94 | 63 | 27 | 36 | actual_net_verified | 下调首选需求量 |
| 1 | FR | partner | T3 | v1:期初196/open/known1 | 70-83 | 92 | 20 | 72 | actual_net_verified | 上调首选需求量 |
| 2 | DE | direct | T1 | v1:期初242/open/known2 | 40-74 | 69 | 22 | 47 | actual_net_verified | 区间无需调整 |
| 2 | DE | direct | T2 | v1:期初189/open/known2 | 58-92 | 69 | 23 | 46 | actual_net_verified | 区间无需调整 |
| 2 | FR | partner | T1 | v1:期初250/open/known2 | 68-91 | 75 | 15 | 60 | actual_net_verified | 区间无需调整 |
| 2 | FR | partner | T3 | v1:期初210/open/known2 | 70-88 | 40 | 3 | 37 | actual_net_verified | 下调首选需求量 |
| 3 | DE | direct | T1 | v1:期初52/open/known3 | 40-80 | 48 | 0 | 48 | actual_net_verified | 区间无需调整 |
| 3 | FR | partner | T3 | - | 66-86 | 24 | 24 | 0 | actual_net_verified | 下调首选需求量 |
| 4 | DE | direct | T1 | v1:期初0/open/known4 | 41-76 | 24 | 24 | 0 | actual_net_verified | 下调首选需求量 |
| 4 | DE | direct | T2 | v1:期初92/open/known4 | 60-88 | 32 | 0 | 32 | actual_net_verified | 下调首选需求量 |
| 4 | FR | partner | T1 | v1:期初40/closed/known4 | - | 0 | - | - | not_scored_closed_window | weekly-stock 在当时已标记 closed；该渠道时窗没有可售/缺货可见性，不能补造销量 |
| 5 | DE | direct | T1 | v2:期初120/open/known5 | 39-79 | 36 | 0 | 36 | return_window_open | 下调首选需求量 |
| 5 | FR | partner | T1 | v1:期初40/open/known5 | 68-92 | 30 | 0 | 30 | return_window_open | 下调首选需求量 |

## 5. 第 5 周录入后的量/版次纠正

- 量：DE/direct/T1 原区间 39–79，实际首选 36，净 36。量偏高：把 DE/T1 首选量下调并复查版本/渠道
- 量：FR/partner/T1 原区间 68–92，实际首选 30，净 30。量偏高：把 FR/T1 首选量下调并复查版本/渠道

## 6. 整箱试配（high 情景；低情景缺口见 JSON）

- 同一发运假设下，低情景缺口：FR/T1 缺 28 单位。
### 6.1 已确认促销/样品：箱归属锁定，不能因预测挪动

| 促销 | 市场 | 批号 | SKU/版本 | 需求周 | 锁定单位 | 箱规格 | 触及整箱 | 发运/到仓 | 窗口 |
|---|---|---|---|---:|---:|---:|---:|---|---|
| P1 | FR | L2 | T1/v1 | 6 | 80 | 10 | 8 | 第6周发/第7周到；最晚第5周发 | late_for_commitment_week_from_current_ship_week |
| P2 | DE | L1 | T1/v2 | 6 | 24 | 12 | 2 | 第6周发/第6周到；最晚第6周发 | window_feasible_if_dispatched_by_latest_ship_week |

#### 库管不可调箱清单

- `L2-FR-C01`：locked_full，P1 为 locked 承诺/预案锁定；未取消前不可调
- `L2-FR-C02`：locked_full，P1 为 locked 承诺/预案锁定；未取消前不可调
- `L2-FR-C03`：locked_full，P1 为 locked 承诺/预案锁定；未取消前不可调
- `L2-FR-C04`：locked_full，P1 为 locked 承诺/预案锁定；未取消前不可调
- `L2-FR-C05`：locked_full，P1 为 locked 承诺/预案锁定；未取消前不可调
- `L2-FR-C06`：locked_full，P1 为 locked 承诺/预案锁定；未取消前不可调
- `L2-FR-C07`：locked_full，P1 为 locked 承诺/预案锁定；未取消前不可调
- `L2-FR-C08`：locked_full，P1 为 locked 承诺/预案锁定；未取消前不可调
- `L1-DE-C01`：locked_full，P2 为 locked 承诺/预案锁定；未取消前不可调
- `L1-DE-C02`：locked_full，P2 为 locked 承诺/预案锁定；未取消前不可调

| 市场 | 锁定不可调箱 | 建议箱 | 其中替代箱 | 准时箱 | 迟到可选箱 |
|---|---:|---:|---:|---:|---:|
| DE | 2 | 18 | 0 | 18 | 0 |
| FR | 8 | 12 | 5 | 12 | 4 |

### 6.2 统一需求组（替代把两个 SKU 连在一起）

| 市场 | 需求组 | 低量 | 高量 | 高情景已配整箱单位 | 高情景缺口 | 动用批号 |
|---|---|---:|---:|---:|---:|---|
| DE | DE:T1+T2 | 92 | 168 | 172 | 0 | L1,L3 |
| FR | FR:T1+T3 | 122 | 172 | 96 | 76 | L4 |

### 6.3 试配建议与需人工批准的转仓

| 市场 | 为了首选 | 实发 | 批号/版本 | 箱数 | 单位 | 替代 | 路线 | 到目标周 | 箱号 | 状态 |
|---|---|---|---|---:|---:|---|---|---|---|---|
| DE | T1 | T1 | L1/v2 | 4 | 48 | 否 | direct_or_same_node | 是 | L1-DE-C03 L1-DE-C04 L1-DE-C05 L1-DE-C06 | direct |
| DE | T2 | T2 | L3/v1 | 7 | 56 | 否 | direct_or_same_node | 是 | L3-DE-C01 L3-DE-C02 L3-DE-C03 L3-DE-C04 L3-DE-C05 L3-DE-C06 L3-DE-C07 | direct |
| FR | T3 | T3 | L4/v1 | 7 | 56 | 否 | direct_or_same_node | 是 | L4-FR-C01 L4-FR-C02 L4-FR-C03 L4-FR-C04 L4-FR-C05 L4-FR-C06 L4-FR-C07 | direct |
| FR | T1 | T3 | L4/v1 | 5 | 40 | 是 | direct_or_same_node | 是 | L4-FR-C08 L4-FR-C09 L4-FR-C10 L4-FR-C11 L4-FR-C12 | direct |
| DE | T1 | T1 | L1/v2 | 3 | 36 | 否 | direct_or_same_node | 是 | L1-DE-C07 L1-DE-C08 L1-DE-C09 | direct |
| DE | T2 | T2 | L3/v1 | 4 | 32 | 否 | direct_or_same_node | 是 | L3-DE-C08 L3-DE-C09 L3-DE-C10 L3-DE-C11 | direct |

**赶不上目标周的可选整箱/到仓窗口**
- FR/T1：L2 T1/v1 可试配 4 箱/40 单位；第6周发运第7周才到，晚于目标第6周；若有第5周前已发运证据需人工确认。

若能证明第 5 周（EU→FR 的最晚发运周）已发运，同口径缺口为：FR/T1 16单位；FR/T3 20单位。这仍需人工确认在途/发运证据。

- 人工批准项：确认单 P1 按第6周发运将在第7周到，晚于第6周；需核查是否已有更早发运/在途证据或人工批准
- 人工批准项：FR/T1 可从 L2 转 4 箱；转仓需人工批准。第6周发运第7周才到，晚于目标第6周；若有第5周前已发运证据需人工确认
- 人工批准项：FR/T3 仍有缺口；合同替代方向 T1 缺少配对观察，不能自动试配

### 6.4 缺口、贴标延迟与跨市场牵连

- 缺口：FR/T1 需 88，已配 40，缺 48 单位（预测 68–88）。
- 缺口：FR/T3 需 84，已配 56，缺 28 单位（预测 54–84）。
- 贴标延迟：L1 第6周可按生效版本/贴标发 DE；FR 尚不可发，下一观察：F3 已知 delayed 到第7周，但没有新的 cleared 事实，不能自动视为可发；下一周状态：conditional_week_7_label_delayed_not_cleared。
- 版次/市场限制：L2 对 DE 当前不可发（version_or_contract_not_effective）；下一周：version_or_contract_not_effective。
- 版次/市场限制：L3 对 FR 当前不可发（version_or_contract_not_effective,label_not_available）；下一周：version_or_contract_not_effective,label_not_available。
- 版次/市场限制：L4 对 DE 当前不可发（version_or_contract_not_effective,label_not_available）；下一周：version_or_contract_not_effective,label_not_available。
- 共享批 L1：实物 120，锁定 24，当前剩余 12，已分 {"DE":84}；确定市场 [{"market":"DE","availableWeek":5,"route":"direct"}]，条件市场 []。同一批实物分配给一个市场后，会减少另一市场可试配量；转仓建议必须人工批准
- 共享批 L2：实物 120，锁定 80，当前剩余 40，已分 {}；确定市场 [{"market":"FR","availableWeek":5,"route":"EU->FR:1w"}]，条件市场 []。同一批实物分配给一个市场后，会减少另一市场可试配量；转仓建议必须人工批准
- 共享批 L3：实物 88，锁定 0，当前剩余 0，已分 {"DE":88}；确定市场 [{"market":"DE","availableWeek":5,"route":"direct"}]，条件市场 []。同一批实物分配给一个市场后，会减少另一市场可试配量；转仓建议必须人工批准
- 共享批 L4：实物 96，锁定 0，当前剩余 0，已分 {"FR":96}；确定市场 [{"market":"FR","availableWeek":6,"route":"direct"}]，条件市场 []。同一批实物分配给一个市场后，会减少另一市场可试配量；转仓建议必须人工批准

### 6.5 路线整箱能力

- EU->FR：1 周，单位上限 120，试配后剩余 40，每箱成本 14。整箱上限：FR/T1/v1:12箱(10/箱)；FR/T3/v1:15箱(8/箱)
- FR->EU：1 周，单位上限 64，试配后剩余 64，每箱成本 11。整箱上限：DE/T1/v2:5箱(12/箱)；DE/T2/v1:8箱(8/箱)

> 本报告所有转仓都只是试配/说明；confirmed 批号归属不变，实际转仓和贴标未 cleared 的发运必须人工批准。