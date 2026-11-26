import { num } from './io.mjs';
import { buildDemandObservations, forecastAll, classifyReason, promotionIdFromReason } from './demand.mjs';
import { activeProduct } from './products.mjs';

export function resolveAsOf(tables) {
  const values = [];
  for (const row of tables['weekly-stock'] ?? []) values.push(num(row.known_week));
  for (const row of tables['label-clearances'] ?? []) values.push(num(row.known_week));
  for (const row of tables.commerce ?? []) {
    values.push(num(row.week));
    if (row.refund_week !== '') values.push(num(row.refund_week));
  }
  for (const name of ['exposures', 'stock', 'promos']) {
    for (const row of tables[name] ?? []) if (row.week !== undefined) values.push(num(row.week));
  }
  return values.length ? Math.max(...values) : 0;
}

export function summarizeActualWeek(dataset, week, asOf) {
  const observations = buildDemandObservations(dataset, { asOf });
  const cells = observations.filter(o => o.week === week);
  const orders = dataset.tables.commerce.filter(r => num(r.week) === week);
  const mature = asOf >= week + 2;

  const byShippedVersion = new Map();
  for (const order of orders) {
    const key = `${order.market}|${order.channel}|${order.shipped}|${order.version}`;
    if (!byShippedVersion.has(key)) {
      byShippedVersion.set(key, {
        market: order.market,
        channel: order.channel,
        shippedSku: order.shipped,
        version: order.version,
        grossUnits: 0,
        refundedUnits: 0,
        orders: [],
      });
    }
    const row = byShippedVersion.get(key);
    const units = num(order.units);
    row.grossUnits += units;
    row.orders.push(order.order);
    if (order.refund_week !== '' && num(order.refund_week) <= asOf) row.refundedUnits += units;
  }

  return {
    week,
    asOf,
    mature,
    observationDeadline: week + 2,
    requested: cells.map(c => ({
      market: c.market,
      channel: c.channel,
      requestedSku: c.sku,
      requestedUnits: c.requestedUnits,
      grossUnits: c.requestedUnits,
      sameChoiceUnits: c.sameChoiceUnits,
      substitutedOutUnits: c.substitutedOutUnits,
      knownRefundUnits: c.knownRefundUnits,
      pendingRefundUnits: c.pendingRefundUnits,
      netUnits: c.requestedUnits - c.knownRefundUnits,
      mature: c.mature,
      visibility: c.visibility,
    })),
    shippedVersions: [...byShippedVersion.values()].map(row => ({ ...row, netUnits: row.grossUnits - row.refundedUnits })),
    refunds: cells.flatMap(c => c.refunds),
  };
}

export function runBacktest(dataset, { asOf = resolveAsOf(dataset.tables), lookback = null } = {}) {
  const weeks = new Set();
  for (const row of dataset.tables.commerce) weeks.add(num(row.week));
  for (const row of dataset.tables.exposures) weeks.add(num(row.week));
  for (const row of dataset.tables['weekly-stock']) weeks.add(num(row.week));

  const results = [];
  for (const targetWeek of [...weeks].sort((a, b) => a - b)) {
    const originObservations = buildDemandObservations(dataset, { asOf: targetWeek });
    const forecasts = forecastAll(dataset, originObservations, { targetWeek, lookback, originWeek: targetWeek });
    const actual = summarizeActualWeek(dataset, targetWeek, asOf);

    for (const actualCell of actual.requested) {
      const forecast = forecasts.find(
        f => f.market === actualCell.market && f.channel === actualCell.channel && f.requestedSku === actualCell.requestedSku,
      );
      if (!forecast) continue;
      if (forecast.status === 'closed_window_not_forecast') {
        results.push({
          targetWeek,
          market: actualCell.market,
          channel: actualCell.channel,
          requestedSku: actualCell.requestedSku,
          status: 'not_scored_closed_window',
          reason: forecast.reason,
          availabilityAtOrigin: forecast.availabilityAtOrigin,
          actualRequestedUnits: actualCell.requestedUnits,
        });
        continue;
      }
      const covered = actualCell.requestedUnits >= forecast.range.low && actualCell.requestedUnits <= forecast.range.high;
      results.push({
        targetWeek,
        market: actualCell.market,
        channel: actualCell.channel,
        requestedSku: actualCell.requestedSku,
        status: actual.mature ? 'actual_net_verified' : 'return_window_open',
        forecastLow: forecast.range.low,
        forecastHigh: forecast.range.high,
        confidence: forecast.confidence,
        actualRequestedUnits: actualCell.requestedUnits,
        actualKnownRefundUnits: actualCell.knownRefundUnits,
        actualNetUnits: actualCell.netUnits,
        pendingRefundUnits: actualCell.pendingRefundUnits,
        mature: actual.mature,
        observationDeadline: actual.observationDeadline,
        requestedCovered: covered,
        quantityCorrection: actualCell.requestedUnits < forecast.range.low
          ? '下调首选需求量'
          : actualCell.requestedUnits > forecast.range.high
            ? '上调首选需求量'
            : '区间无需调整',
        availabilityAtOrigin: forecast.availabilityAtOrigin,
      });
    }
  }

  const scored = results.filter(r => r.forecastLow !== undefined);
  return {
    asOf,
    results,
    summary: {
      scoredWeeks: new Set(scored.map(r => r.targetWeek)).size,
      scoredCells: scored.length,
      requestedCoverage: scored.length ? Number((scored.filter(r => r.requestedCovered).length / scored.length).toFixed(3)) : null,
      matureVerified: scored.filter(r => r.status === 'actual_net_verified').length,
      pendingReturnWindows: scored.filter(r => r.status === 'return_window_open').length,
    },
  };
}

export function buildEntryCorrections(dataset, { week, asOf = resolveAsOf(dataset.tables), lookback = null } = {}) {
  const orders = dataset.tables.commerce.filter(r => num(r.week) === week);
  if (orders.length === 0) {
    return { week, status: 'awaiting_real_sales', corrections: [], message: `第${week}周还没有真实销售记录` };
  }

  const originObservations = buildDemandObservations(dataset, { asOf: week });
  const forecasts = forecastAll(dataset, originObservations, { targetWeek: week, lookback, originWeek: week });
  const actual = summarizeActualWeek(dataset, week, asOf);
  const corrections = [];

  for (const actualCell of actual.requested) {
    const forecast = forecasts.find(
      f => f.market === actualCell.market && f.channel === actualCell.channel && f.requestedSku === actualCell.requestedSku,
    );
    if (!forecast || forecast.status === 'closed_window_not_forecast') continue;
    let action = '区间内，暂不调整量';
    if (actualCell.requestedUnits < forecast.range.low) action = `量偏高：把 ${actualCell.market}/${actualCell.requestedSku} 首选量下调并复查版本/渠道`;
    if (actualCell.requestedUnits > forecast.range.high) action = `量偏低：把 ${actualCell.market}/${actualCell.requestedSku} 首选量上调并检查缺货可见性`;
    corrections.push({
      type: 'quantity',
      market: actualCell.market,
      channel: actualCell.channel,
      requestedSku: actualCell.requestedSku,
      priorRange: forecast.range,
      actualRequestedUnits: actualCell.requestedUnits,
      actualNetUnits: actualCell.netUnits,
      action,
    });
  }

  for (const order of orders) {
    const expectedShipped = activeProduct(dataset.tables.products, {
      sku: order.shipped,
      market: order.market,
      week,
      version: order.version,
    });
    if (!expectedShipped) {
      const fallback = activeProduct(dataset.tables.products, { sku: order.shipped, market: order.market, week });
      corrections.push({
        type: 'version',
        severity: 'correction_required',
        market: order.market,
        order: order.order,
        requestedSku: order.requested,
        shippedSku: order.shipped,
        enteredVersion: order.version,
        expectedVersion: fallback?.version ?? '无当地生效版本',
        action: fallback
          ? `第${week}周 ${order.market} ${order.shipped} 应核对为 ${fallback.version}；录入版本 ${order.version} 不在生效区间`
          : `第${week}周 ${order.market} 没有 ${order.shipped} 的生效版本/合同`,
      });
    }
  }

  for (const row of dataset.tables['weekly-stock'].filter(r => num(r.week) === week)) {
    const active = activeProduct(dataset.tables.products, {
      sku: row.sku,
      market: row.market,
      week,
      version: row.version,
    });
    if (!active) {
      const fallback = activeProduct(dataset.tables.products, { sku: row.sku, market: row.market, week });
      corrections.push({
        type: 'version',
        severity: 'correction_required',
        market: row.market,
        channel: row.channel,
        enteredVersion: row.version,
        sku: row.sku,
        expectedVersion: fallback?.version ?? '无当地生效版本',
        action: `weekly-stock 第${week}周 ${row.market}/${row.sku} 版本 ${row.version} 需纠正为 ${fallback?.version ?? '无生效版本'}`,
      });
    }
  }

  return { week, asOf, status: 'corrections_ready', mature: actual.mature, corrections };
}

export function verifyPromoRefunds(dataset, { asOf = resolveAsOf(dataset.tables) } = {}) {
  const checks = [];
  for (const order of dataset.tables.commerce) {
    const reasonClass = classifyReason(order.reason);
    if (reasonClass !== 'promo_misship' && reasonClass !== 'wrong_shipment') continue;
    const week = num(order.week);
    const originObservations = buildDemandObservations(dataset, { asOf: week });
    const forecasts = forecastAll(dataset, originObservations, { targetWeek: week, originWeek: week });
    const forecast = forecasts.find(
      f => f.market === order.market && f.channel === order.channel && f.requestedSku === order.requested,
    );
    checks.push({
      order: order.order,
      promotionId: promotionIdFromReason(order.reason),
      reasonClass,
      market: order.market,
      week,
      units: num(order.units),
      refundWeek: order.refund_week === '' ? null : num(order.refund_week),
      priorRange: forecast?.range ?? null,
      verification: '错发退款冲减实际净履约；首选需求预测仍按 requested 核验，错发责任单独归类',
      promoSampleRelease: 'not_released: 退款/错发不等于客户或经销商已承诺取消，只有 promos.state=cancelled/canceled 才释放',
    });
  }
  return checks;
}
