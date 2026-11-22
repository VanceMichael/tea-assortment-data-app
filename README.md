# 海外仓小包装黑茶的需求替代与试配复核

业务资料均为合成记录。表头字段及跨表引用见 `fixtures/format.json`。

## 数据说明

week 为海外仓相对周，负数是上季周，表内 SKUs 可重复用但不同版本仅在 market 对应生效周才可用。case_units 是该市场当前外箱配置。order 记录首选及实际发货，refund_week 仅在相应周起可知，发货周后的两个完整周用来核对退货，未满窗口标为待观察。visible_oos_hours 表示可在商城看到缺货信息的小时，不含关店时段。
促销按批号锁库存，confirmed 没有取消事由时仍锁定，proposed 只用于预案。allowed_substitute 仅为合同兼容条件，实际转化需要观察支持。跨仓按整箱及目的地上架可用周核算，已到仓和可用于某市场分别记录。

CSV 使用 UTF-8、逗号分隔，无引号与内嵌换行。未提供的字段是空字符串，作为关系值的 `-` 表示不适用。多值字段用竖线分隔，数值和日期单位见业务约定。

## 资料检查

使用 Node.js 22.23.4，依赖仅为 Node.js 标准库。运行 `npm ci --ignore-scripts --offline` 准备工作区。

运行 `npm run check:materials` 检查合成交接资料的字段与记录引用。运行 `npm test` 检查交接资料的读取和校验。
