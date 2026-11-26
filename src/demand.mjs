import { num, splitList } from './io.mjs';
import { activeProduct, substitutionPolicy } from './products.mjs';

export function classifyReason(reason = '') {
  const text = String(reason).toLowerCase();
  if (text.includes('promo') && /(miss|wrong|错发|误发)/.test(text)) return 'promo_misship';
  if (/(错发|误发|wrong.?ship|misship|mis-ship)/.test(text)) return 'wrong_shipment';
  if (text.includes('replacement') || text.includes('替代')) return 'replacement';
  if (text.includes('damage') || text.includes('破损') || text.includes('质量')) return 'damage';
  if (text === '' || text === 'none') return 'none';
  return 'other';
}

export function promotionIdFromReason(reason = '') {
  const match = String(reason).match(/(?:promo(?:_misship)?|promotion)[::#-]?([A-Za-z0-9_-]+)/i);
  return match ? match[1] : '';
}

function emptyCell(week, market, channel, sku) {
  return {
    key: `${market}|${channel}|${sku}|${week}`,
    week,
    market,
    channel,
    sku,
    requestedUnits: 0,
    orderCount: 0,
    sameChoiceUnits: 0,
    substitutedOutUnits: 0,
    flows: {},
    grossShippedBySku: {},
    knownRefundUnits: 0,
    knownRefundByShippedSku: {},
    knownRefundByVersion: {},
    pendingRefundUnits: 0,
    refunds: [],
    orderIds: [],
    exposure: null,
    weeklyStock: [],
    visibility: 'missing_exposure',
    closed: false,
    mature: false,
    observationDeadline: week + 2,
  };
}

function flowFor(cell, target) {
  if (!cell.flows[target]) {
    cell.flows[target] = {
      targetSku: target,
      grossUnits: 0,
      orderCount: 0,
      refundedUnits: 0,
      pendingRefundUnits: 0,
      netUnits: 0,
      orderIds: [],
      weeks: new Set(),
    };
  }
  return cell.flows[target];
}

export function visibilityOf(exposure, weeklyStock = []) {
  const availableHours = num(exposure?.available_hours);
  const visibleOosHours = num(exposure?.visible_oos_hours);
  const sessions = num(exposure?.observed_sessions);
  const closed = weeklyStock.length > 0 && weeklyStock.every(row => row.window === 'closed');

  if (!exposure) {
    return {
      code: closed ? 'closed_no_exposure' : 'missing_exposure',
      availableHours,
      visibleOosHours,
      totalVisibleHours: availableHours + visibleOosHours,
      oosShare: availableHours + visibleOosHours > 0 ? visibleOosHours / (availableHours + visibleOosHours) : null,
      abundant: false,
      sessions,
      closed,
      sellable: false,
      visibleShortage: false,
      observableForUplift: false,
    };
  }

  let code;
  if (availableHours === 0 && visibleOosHours === 0 && sessions === 0) {
    code = closed ? 'closed_no_observation' : 'no_visibility';
  } else if (availableHours > 0 && visibleOosHours === 0) {
    code = 'ample';
  } else if (availableHours === 0 && visibleOosHours > 0) {
    code = 'visible_stockout';
  } else {
    code = 'mixed';
  }

  return {
    code,
    availableHours,
    visibleOosHours,
    totalVisibleHours: availableHours + visibleOosHours,
    oosShare: availableHours + visibleOosHours > 0
      ? Number((visibleOosHours / (availableHours + visibleOosHours)).toFixed(3))
      : null,
    abundant: availableHours > 0 && visibleOosHours / Math.max(1, availableHours + visibleOosHours) <= 0.2,
    sessions,
    closed,
    sellable: availableHours > 0,
    visibleShortage: visibleOosHours > 0,
    observableForUplift: code !== 'no_visibility' && code !== 'closed_no_observation' && code !== 'closed_no_exposure',
  };
}

export function buildDemandObservations(dataset, { asOf = Number.POSITIVE_INFINITY } = {}) {
  const { tables } = dataset;
  const cells = new Map();
  const getCell = (week, market, channel, sku) => {
    const key = `${market}|${channel}|${sku}|${week}`;
    if (!cells.has(key)) cells.set(key, emptyCell(num(week), market, channel, sku));
    return cells.get(key);
  };

  for (const order of tables.commerce ?? []) {
    const week = num(order.week);
    const cell = getCell(week, order.market, order.channel, order.requested);
    const units = num(order.units);
    const refundWeek = order.refund_week === '' ? null : num(order.refund_week);
    const refundKnown = refundWeek !== null && refundWeek <= asOf;
    const reasonClass = classifyReason(order.reason);

    cell.requestedUnits += units;
    cell.orderCount += 1;
    cell.orderIds.push(order.order);
    cell.grossShippedBySku[order.shipped] = (cell.grossShippedBySku[order.shipped] ?? 0) + units;

    let flow;
    if (order.requested === order.shipped) {
      cell.sameChoiceUnits += units;
      flow = flowFor(cell, order.shipped);
    } else {
      cell.substitutedOutUnits += units;
      flow = flowFor(cell, order.shipped);
    }
    flow.grossUnits += units;
    flow.orderCount += 1;
    flow.orderIds.push(order.order);
    flow.weeks.add(week);

    if (refundKnown) {
      cell.knownRefundUnits += units;
      cell.knownRefundByShippedSku[order.shipped] = (cell.knownRefundByShippedSku[order.shipped] ?? 0) + units;
      const versionKey = `${order.shipped}/${order.version}`;
      cell.knownRefundByVersion[versionKey] = (cell.knownRefundByVersion[versionKey] ?? 0) + units;
      flow.refundedUnits += units;
      cell.refunds.push({
        order: order.order,
        week,
        refundWeek,
        requestedSku: order.requested,
        shippedSku: order.shipped,
        shippedVersion: order.version,
        units,
        reason: order.reason,
        reasonClass,
        promotionId: promotionIdFromReason(order.reason),
      });
    } else if (refundWeek !== null) {
      cell.pendingRefundUnits += units;
      flow.pendingRefundUnits += units;
    }
  }

  for (const exposure of tables.exposures ?? []) {
    const cell = getCell(num(exposure.week), exposure.market, exposure.channel, exposure.sku);
    cell.exposure = exposure;
  }

  for (const row of tables['weekly-stock'] ?? []) {
    const cell = getCell(num(row.week), row.market, row.channel, row.sku);
    cell.weeklyStock.push(row);
  }

  const result = [];
  for (const cell of cells.values()) {
    const visibility = visibilityOf(cell.exposure, cell.weeklyStock);
    cell.visibility = visibility.code;
    cell.visibilityDetail = visibility;
    cell.closed = visibility.closed;
    cell.mature = asOf >= cell.observationDeadline;
    for (const flow of Object.values(cell.flows)) {
      flow.netUnits = flow.grossUnits - flow.refundedUnits;
      flow.weeks = [...flow.weeks].sort((a, b) => a - b);
    }
    result.push(cell);
  }
  return result.sort((a, b) => a.week - b.week || a.market.localeCompare(b.market) || a.channel.localeCompare(b.channel) || a.sku.localeCompare(b.sku));
}

export function quantile(values, q) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  if (xs.length === 1) return xs[0];
  const pos = (xs.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return xs[base + 1] !== undefined ? xs[base] + rest * (xs[base + 1] - xs[base]) : xs[base];
}

function roundOutward(low, high) {
  return { low: Math.max(0, Math.floor(low)), high: Math.max(0, Math.ceil(high)) };
}

export function forecastScope(observations, products, { market, channel, sku, targetWeek, lookback = null } = {}) {
  const policy = substitutionPolicy(products, { requestedSku: sku, market, week: targetWeek });
  const scopeObs = observations.filter(o => o.market === market && o.channel === channel && o.sku === sku);
  const history = scopeObs
    .filter(o => o.week < targetWeek)
    .filter(o => lookback === null || o.week >= targetWeek - lookback)
    .sort((a, b) => a.week - b.week);

  const excludedWeeks = history
    .filter(o => o.visibility === 'no_visibility' || o.visibility === 'closed_no_observation' || o.visibility === 'closed_no_exposure')
    .map(o => ({ week: o.week, reason: o.closed ? 'closed_window' : 'neither_sellable_nor_visible_oos' }));

  const usable = history.filter(
    o => !excludedWeeks.some(e => e.week === o.week) && (o.requestedUnits > 0 || o.visibilityDetail?.observableForUplift),
  );

  const requestedSeries = usable.map(o => o.requestedUnits);
  const sessionRates = usable
    .filter(o => o.visibilityDetail?.sessions > 0 && o.requestedUnits > 0)
    .map(o => o.requestedUnits / o.visibilityDetail.sessions);
  const hourRates = usable
    .filter(o => {
      const h = (o.visibilityDetail?.availableHours ?? 0) + (o.visibilityDetail?.visibleOosHours ?? 0);
      return h > 0 && o.requestedUnits > 0;
    })
    .map(o => {
      const h = o.visibilityDetail.availableHours + o.visibilityDetail.visibleOosHours;
      return o.requestedUnits / h;
    });

  const sessionLevel = quantile(usable.map(o => o.visibilityDetail?.sessions ?? 0).filter(x => x > 0), 0.5);
  const sessionRateUpper = quantile(sessionRates, sessionRates.length >= 4 ? 0.75 : Math.max(0, sessionRates.length - 1) / Math.max(1, sessionRates.length - 1) || 0.5);
  const hourRateMedian = quantile(hourRates, 0.5);
  const weeklyPotential = usable.map(o => {
    const sessionUplift = o.visibilityDetail?.sessions && sessionRateUpper != null
      ? o.visibilityDetail.sessions * sessionRateUpper
      : o.requestedUnits;
    return Math.max(o.requestedUnits, sessionUplift);
  });

  let range;
  let confidence = 'low';
  if (usable.length === 0) {
    range = { low: 0, high: 0 };
    confidence = 'insufficient_evidence';
  } else {
    const q1 = quantile(requestedSeries, requestedSeries.length >= 4 ? 0.25 : 0);
    const medianRequested = quantile(requestedSeries, 0.5);
    const q3Potential = quantile(weeklyPotential, requestedSeries.length >= 4 ? 0.75 : 1);
    const sessionForecast = sessionLevel && sessionRateUpper != null ? sessionLevel * sessionRateUpper : 0;
    const high = Math.max(q3Potential ?? medianRequested, sessionForecast, medianRequested);
    range = roundOutward(q1 ?? Math.min(...requestedSeries), high);
    confidence = usable.length >= 6 ? 'medium' : 'low';
  }

  const targetVersion = policy.preferred?.version ?? null;
  const versionWeeks = new Set(
    history.map(o => activeProduct(products, { sku, market, week: o.week })?.version).filter(Boolean),
  );
  const versionChange = targetVersion != null && versionWeeks.size > 0 && ![...versionWeeks].every(v => v === targetVersion);

  const substitution = policy.contractualTargets.map(targetSku => {
    const targetEligible = policy.eligibleTargets.includes(targetSku);
    const paired = usable.filter(o => (o.flows[targetSku]?.grossUnits ?? 0) > 0);
    const gross = paired.reduce((sum, o) => sum + o.flows[targetSku].grossUnits, 0);
    const refunded = paired.reduce((sum, o) => sum + o.flows[targetSku].refundedUnits, 0);
    const pending = paired.reduce((sum, o) => sum + o.flows[targetSku].pendingRefundUnits, 0);
    const requestedOverPairedWeeks = paired.reduce((sum, o) => sum + o.requestedUnits, 0);
    const allRequested = usable.reduce((sum, o) => sum + o.requestedUnits, 0);
    const weeklyShares = paired.map(o => ({
      week: o.week,
      units: o.flows[targetSku].grossUnits,
      share: o.requestedUnits ? Number((o.flows[targetSku].grossUnits / o.requestedUnits).toFixed(3)) : null,
      visibility: o.visibility,
    }));
    const stockoutCells = paired.filter(o => o.visibility === 'visible_stockout' || o.visibility === 'mixed');
    const ampleCells = paired.filter(o => o.visibility === 'ample' || o.visibilityDetail?.abundant);
    const strictAmpleCells = paired.filter(o => o.visibility === 'ample');
    const soGross = stockoutCells.reduce((s, o) => s + o.flows[targetSku].grossUnits, 0);
    const soRequested = stockoutCells.reduce((s, o) => s + o.requestedUnits, 0);
    const ampleGross = ampleCells.reduce((s, o) => s + o.flows[targetSku].grossUnits, 0);
    const ampleRequested = ampleCells.reduce((s, o) => s + o.requestedUnits, 0);
    const strictAmpleGross = strictAmpleCells.reduce((s, o) => s + o.flows[targetSku].grossUnits, 0);
    const strictAmpleRequested = strictAmpleCells.reduce((s, o) => s + o.requestedUnits, 0);

    const reasons = [];
    let direction = 'identified';
    if (gross === 0) {
      direction = 'unknown';
      reasons.push('合同允许替代，但时窗内没有“本来想买 A、实际收到 B”的配对订单');
      if (history.some(o => o.visibility === 'no_visibility' || o.closed)) {
        reasons.push('部分候选周既无可售时长也无可见缺货页/处于 closed 窗口，不能据此判断方向');
      }
    }
    if (!policy.eligibleTargets.includes(targetSku)) {
      direction = 'blocked_by_contract_or_version';
      reasons.push(...policy.inactiveTargets.filter(x => x.sku === targetSku).map(x => x.reason));
    }

    return {
      fromSku: sku,
      toSku: targetSku,
      targetEligibleAtTargetWeek: targetEligible,
      direction,
      reasons,
      observedOrderCount: paired.reduce((s, o) => s + o.flows[targetSku].orderCount, 0),
      observedGrossUnits: gross,
      knownRefundedUnits: refunded,
      pendingRefundUnits: pending,
      netRetainedUnits: gross - refunded,
      aggregateShareOfRequested: allRequested ? Number((gross / allRequested).toFixed(3)) : null,
      shareWithinPairedWeeks: requestedOverPairedWeeks ? Number((gross / requestedOverPairedWeeks).toFixed(3)) : null,
      refundRate: gross ? Number((refunded / gross).toFixed(3)) : null,
      retainedRate: gross ? Number(((gross - refunded) / gross).toFixed(3)) : null,
      stockoutWindowShare: soRequested ? Number((soGross / soRequested).toFixed(3)) : null,
      ampleWindowShare: ampleRequested ? Number((ampleGross / ampleRequested).toFixed(3)) : 0,
      strictAmpleWindowShare: strictAmpleRequested ? Number((strictAmpleGross / strictAmpleRequested).toFixed(3)) : 0,
      ampleWindowDefinition: 'visible_oos_hours/(available+visible_oos)<=0.2；strict 为 OOS=0',
      weeklyShares,
      evidenceWeeks: paired.map(o => o.week),
    };
  });

  const unknownDirections = substitution
    .filter(s => s.direction === 'unknown')
    .map(s => ({ market, channel, fromSku: sku, toSku: s.toSku, reasons: s.reasons }));

  const matureCells = history.filter(o => o.mature);
  const matureGrossUnits = matureCells.reduce((sum, o) => sum + o.requestedUnits, 0);
  const matureRefundUnits = matureCells.reduce((sum, o) => sum + o.knownRefundUnits, 0);
  const netRetentionRate = matureGrossUnits ? Number(((matureGrossUnits - matureRefundUnits) / matureGrossUnits).toFixed(3)) : null;
  const netRange = netRetentionRate == null
    ? null
    : { low: Math.floor(range.low * netRetentionRate), high: Math.ceil(range.high * netRetentionRate) };

  const ampleLikeCells = usable.filter(o => o.visibilityDetail?.abundant);
  const visibleShortageCells = usable.filter(o => o.visibilityDetail?.visibleShortage);
  const evidenceSummary = {
    ampleLikeWeeks: ampleLikeCells.map(o => o.week),
    visibleShortageWeeks: visibleShortageCells.map(o => o.week),
    ampleLikeMedianRequestedUnits: median(ampleLikeCells.map(o => o.requestedUnits)),
    visibleShortageMedianRequestedUnits: median(visibleShortageCells.map(o => o.requestedUnits)),
    note: 'ampleLike 定义为有可售时长且缺货时长占可见时长 <=20%；strict ample 为 visible_oos_hours=0',
  };

  return {
    market,
    channel,
    requestedSku: sku,
    preferredVersionAtTarget: targetVersion,
    gramsAtTarget: policy.preferred?.grams ?? null,
    caseUnits: policy.preferred?.caseUnits ?? null,
    targetWeek,
    window: {
      lookbackWeeks: lookback,
      fromWeek: usable[0]?.week ?? null,
      toWeek: usable.at(-1)?.week ?? null,
      weeksUsed: usable.map(o => o.week),
      excludedWeeks,
      hourBasis: 'available_hours + visible_oos_hours',
      sessionBasis: 'observed_sessions',
    },
    range,
    netRange,
    netRetentionRate,
    matureEvidenceWeeks: matureCells.map(o => o.week),
    evidenceSummary,
    confidence,
    versionChangeAcrossHistory: versionChange,
    observedRequestedUnits: usable.reduce((s, o) => s + o.requestedUnits, 0),
    sameChoiceUnits: usable.reduce((s, o) => s + o.sameChoiceUnits, 0),
    substitutedOutUnits: usable.reduce((s, o) => s + o.substitutedOutUnits, 0),
    medianRequestedUnits: median(requestedSeries),
    sessionLevel: sessionLevel ? Number(sessionLevel.toFixed(1)) : null,
    sessionRateUpper: sessionRateUpper != null ? Number(sessionRateUpper.toFixed(3)) : null,
    hourRateMedian: hourRateMedian != null ? Number(hourRateMedian.toFixed(3)) : null,
    substitution,
    unknownDirections,
    availabilityAtOrigin: null,
  };
}

function median(xs) {
  return quantile(xs, 0.5);
}

export function forecastAll(dataset, observations, { targetWeek, lookback = null, originWeek = targetWeek } = {}) {
  const { tables } = dataset;
  const keys = new Set();
  for (const o of observations) keys.add(`${o.market}|${o.channel}|${o.sku}`);
  for (const p of tables.products) {
    if (num(p.from_week) <= targetWeek) keys.add(`${p.market}|${channelForMarket(tables, p.market)}|${p.sku}`);
  }

  const forecasts = [];
  for (const key of keys) {
    const [market, channel, sku] = key.split('|');
    if (!channel || channel === 'undefined') continue;
    const weekly = tables['weekly-stock'].filter(
      r => num(r.week) === targetWeek && r.market === market && r.channel === channel && r.sku === sku && num(r.known_week) <= originWeek,
    );
    const closed = weekly.length > 0 && weekly.every(r => r.window === 'closed');
    const forecast = forecastScope(observations, tables.products, { market, channel, sku, targetWeek, lookback });
    forecast.availabilityAtOrigin = weekly.map(r => ({
      version: r.version,
      openingUnits: num(r.opening_units),
      knownWeek: num(r.known_week),
      window: r.window,
    }));
    if (closed) {
      forecast.status = 'closed_window_not_forecast';
      forecast.range = { low: 0, high: 0 };
      forecast.reason = 'weekly-stock 在当时已标记 closed；该渠道时窗没有可售/缺货可见性，不能补造销量';
    } else if (forecast.confidence === 'insufficient_evidence') {
      forecast.status = 'insufficient_evidence';
    } else {
      forecast.status = 'forecast';
    }
    forecasts.push(forecast);
  }
  return forecasts.sort((a, b) => a.market.localeCompare(b.market) || a.channel.localeCompare(b.channel) || a.requestedSku.localeCompare(b.requestedSku));
}

function channelForMarket(tables, market) {
  const fromExposure = tables.exposures.find(r => r.market === market)?.channel;
  if (fromExposure) return fromExposure;
  const fromCommerce = tables.commerce.find(r => r.market === market)?.channel;
  return fromCommerce ?? '';
}

export function allUnknownDirections(forecasts) {
  return forecasts.flatMap(f => f.unknownDirections ?? []);
}
