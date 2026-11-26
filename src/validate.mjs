import { checkLinks } from '../tools/check-materials.mjs';
import { num, splitList } from './io.mjs';

const VALID_PROMO_STATES = new Set(['confirmed', 'proposed', 'cancelled', 'canceled', 'fulfilled']);
const VALID_LABEL_STATES = new Set(['cleared', 'awaiting', 'delayed', 'not_required']);

export function validateDataset(dataset) {
  const { tables, format } = dataset;
  const errors = [];
  checkLinks(tables, format.links);

  for (const row of tables.products ?? []) {
    if (num(row.case_units) <= 0) errors.push(`products ${row.sku}/${row.version}/${row.market} 的 case_units 必须为正`);
    if (num(row.from_week) === 0 && row.from_week !== '0') errors.push(`products ${row.sku} 缺少 from_week`);
  }
  for (const row of tables.commerce ?? []) {
    if (num(row.units) <= 0) errors.push(`commerce ${row.order} 的 units 必须为正`);
    if (row.refund_week !== '' && num(row.refund_week) < num(row.week)) {
      errors.push(`commerce ${row.order} 的 refund_week 早于发货周`);
    }
  }
  for (const row of tables.promos ?? []) {
    if (!VALID_PROMO_STATES.has(row.state)) errors.push(`promos ${row.promotion} 状态不受支持：${row.state}`);
    if (num(row.units) <= 0) errors.push(`promos ${row.promotion} 的 units 必须为正`);
  }
  for (const row of tables['label-clearances'] ?? []) {
    if (!VALID_LABEL_STATES.has(row.state)) errors.push(`label-clearances ${row.notice} 状态不受支持：${row.state}`);
  }
  for (const row of tables.transfers ?? []) {
    if (num(row.travel_weeks) < 0) errors.push(`transfers ${row.from}->${row.to} 的 travel_weeks 不能为负`);
    if (num(row.units_limit) <= 0) errors.push(`transfers ${row.from}->${row.to} 的 units_limit 必须为正`);
  }

  // Confirmed promos must fit in their locked lot.
  const lots = new Map(tables.stock.map(row => [row.lot, row]));
  const lockedByLot = new Map();
  for (const promo of tables.promos ?? []) {
    if (promo.state !== 'confirmed') continue;
    lockedByLot.set(promo.lot, (lockedByLot.get(promo.lot) ?? 0) + num(promo.units));
  }
  for (const [lot, units] of lockedByLot) {
    const stockRow = lots.get(lot);
    if (stockRow && units > num(stockRow.units)) {
      errors.push(`批号 ${lot} 已确认促销/样品锁定 ${units}，超过库存 ${stockRow.units}`);
    }
  }

  if (errors.length) throw new Error(errors.join('\n'));
  return { valid: true, checkedAt: new Date().toISOString() };
}

export function contractEdges(products) {
  const edges = [];
  for (const row of products) {
    for (const target of splitList(row.allowed_substitute)) {
      edges.push({
        market: row.market,
        fromSku: row.sku,
        fromVersion: row.version,
        toSku: target,
        effectiveFrom: num(row.from_week),
      });
    }
  }
  return edges;
}
