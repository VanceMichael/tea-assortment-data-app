import { num, splitList } from './io.mjs';

export function productRows(products) {
  return products.map(row => ({
    ...row,
    grams: num(row.grams),
    fromWeek: num(row.from_week),
    caseUnits: num(row.case_units),
    substitutes: splitList(row.allowed_substitute),
  }));
}

/**
 * Build slowly-changing SKU intervals. A version starts at from_week and ends
 * immediately before the next version of the same market/SKU starts.
 */
export function buildVersionIntervals(products) {
  const rows = productRows(products);
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.sku}|${row.market}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.fromWeek - b.fromWeek || a.version.localeCompare(b.version));
    list.forEach((row, index) => {
      row.toWeek = index + 1 < list.length ? list[index + 1].fromWeek - 1 : Number.POSITIVE_INFINITY;
    });
  }
  return rows;
}

export function activeProduct(products, { sku, market, week, version = '' }) {
  const intervals = buildVersionIntervals(products);
  const matches = intervals.filter(
    row => row.sku === sku && row.market === market && row.fromWeek <= week && week <= row.toWeek,
  );
  if (version) {
    const exact = matches.find(row => row.version === version);
    return exact ?? null;
  }
  if (matches.length === 0) return null;
  return matches.sort((a, b) => b.fromWeek - a.fromWeek)[0];
}

export function allActiveProducts(products, { market, week } = {}) {
  return buildVersionIntervals(products).filter(
    row => (market === undefined || row.market === market) && row.fromWeek <= week && week <= row.toWeek,
  );
}

export function substitutionPolicy(products, { requestedSku, market, week }) {
  const preferred = activeProduct(products, { sku: requestedSku, market, week });
  if (!preferred) {
    return { preferred: null, contractualTargets: [], eligibleTargets: [], reasons: [`${market} 第${week}周没有 ${requestedSku} 的生效版本`] };
  }
  const contractualTargets = preferred.substitutes;
  const eligibleTargets = [];
  const inactiveTargets = [];
  for (const targetSku of contractualTargets) {
    const target = activeProduct(products, { sku: targetSku, market, week });
    if (target) eligibleTargets.push(targetSku);
    else inactiveTargets.push({ sku: targetSku, reason: `${targetSku} 在 ${market} 第${week}周未生效` });
  }
  return { preferred, contractualTargets, eligibleTargets, inactiveTargets, reasons: [] };
}

export function casePackFor(products, { sku, market, week, version = '' }) {
  const row = activeProduct(products, { sku, market, week, version });
  return row?.caseUnits ?? null;
}

export function toCases(units, caseUnits, rounding = 'ceil') {
  if (!caseUnits || caseUnits <= 0) return null;
  if (rounding === 'floor') return Math.floor(units / caseUnits);
  if (rounding === 'round') return Math.round(units / caseUnits);
  return Math.ceil(units / caseUnits);
}
