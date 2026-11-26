import { num, splitList } from './io.mjs';
import { activeProduct, allActiveProducts, casePackFor } from './products.mjs';
import { resolveAsOf } from './review.mjs';

export const DEFAULT_MARKET_NODES = { DE: 'EU', FR: 'FR' };

export function marketNode(market, tables, marketNodes = DEFAULT_MARKET_NODES) {
  if (marketNodes[market]) return marketNodes[market];
  const warehouses = new Set((tables.stock ?? []).map(r => r.warehouse));
  if (warehouses.has(market)) return market;
  const hubs = [...warehouses].filter(w => w !== market);
  return hubs[0] ?? market;
}

export function buildPromoLocks(dataset, { asOf = resolveAsOf(dataset.tables), includeProposed = false } = {}) {
  const lotById = new Map(dataset.tables.stock.map(row => [row.lot, row]));
  return dataset.tables.promos.map(promo => {
    const lot = lotById.get(promo.lot);
    const pack = casePackFor(dataset.tables.products, {
      sku: lot?.sku,
      market: promo.market,
      week: num(promo.by_week),
      version: lot?.version,
    });
    const units = num(promo.units);
    const fullCases = pack ? Math.floor(units / pack) : 0;
    const remainder = pack ? units % pack : units;
    const touchedCases = pack ? Math.ceil(units / pack) : 0;
    let reservationState = 'locked';
    let adjustable = false;
    if (promo.state === 'proposed') {
      reservationState = includeProposed ? 'scenario_hold' : 'proposed_not_locked';
      adjustable = !includeProposed;
    } else if (promo.state === 'cancelled' || promo.state === 'canceled') {
      reservationState = 'cancelled_released';
      adjustable = true;
    } else if (promo.state === 'fulfilled') {
      reservationState = 'fulfilled_consumed';
      adjustable = false;
    }
    return {
      promotion: promo.promotion,
      market: promo.market,
      lot: promo.lot,
      sku: lot?.sku ?? '',
      version: lot?.version ?? '',
      byWeek: num(promo.by_week),
      units,
      state: promo.state,
      reservationState,
      locked: promo.state === 'confirmed' || (includeProposed && promo.state === 'proposed'),
      consumed: promo.state === 'fulfilled',
      released: promo.state === 'cancelled' || promo.state === 'canceled',
      caseUnits: pack,
      fullLockedCases: fullCases,
      remainderUnits: remainder,
      touchedCases,
      adjustable,
      releaseRule: promo.state === 'confirmed'
        ? 'confirmed 促销/样品未取消前不得释放；退款或错发核验也不构成取消'
        : promo.state === 'proposed'
          ? 'proposed 仅用于预案，不锁定实物'
          : '已有承诺取消，可释放',
    };
  });
}

export function labelStatusFor(dataset, lotRow, market, week, asOf) {
  const notices = dataset.tables['label-clearances']
    .filter(r => r.lot === lotRow.lot && r.market === market && num(r.known_week) <= asOf)
    .sort((a, b) => num(a.known_week) - num(b.known_week) || a.notice.localeCompare(b.notice));
  const latest = notices.at(-1);
  const listed = splitList(lotRow.label_markets).includes(market);

  if (latest?.state === 'cleared') {
    return {
      firm: true,
      code: 'label_cleared',
      notice: latest.notice,
      availableWeek: Math.max(num(lotRow.from_week), num(latest.expected_from)),
      conditionalWeek: null,
      detail: `${latest.notice} 已 cleared`,
    };
  }
  if (latest?.state === 'delayed') {
    return {
      firm: false,
      code: 'label_delayed_not_cleared',
      notice: latest.notice,
      availableWeek: null,
      conditionalWeek: num(latest.expected_from),
      originalExpectedWeek: notices.find(n => n.state === 'awaiting') ? num(notices.find(n => n.state === 'awaiting').expected_from) : null,
      detail: `${latest.notice} 已知 delayed 到第${latest.expected_from}周，但没有新的 cleared 事实，不能自动视为可发`,
    };
  }
  if (latest?.state === 'awaiting') {
    return {
      firm: false,
      code: 'label_awaiting_not_cleared',
      notice: latest.notice,
      availableWeek: null,
      conditionalWeek: num(latest.expected_from),
      detail: `${latest.notice} 仍为 awaiting；预告到期但未 cleared 也不能自动发运`,
    };
  }
  if (listed) {
    return { firm: true, code: 'label_listed', notice: null, availableWeek: num(lotRow.from_week), conditionalWeek: null, detail: 'stock.label_markets 已列该市场' };
  }
  return { firm: false, code: 'label_not_available', notice: null, availableWeek: null, conditionalWeek: null, detail: '没有当地贴标市场标记或 cleared 记录' };
}

function routeFor(dataset, fromWarehouse, toNode) {
  if (fromWarehouse === toNode) {
    return { from: fromWarehouse, to: toNode, travelWeeks: 0, unitsLimit: Number.POSITIVE_INFINITY, costPerCase: 0, direct: true };
  }
  const row = dataset.tables.transfers.find(r => r.from === fromWarehouse && r.to === toNode);
  if (!row) return null;
  return {
    from: row.from,
    to: row.to,
    travelWeeks: num(row.travel_weeks),
    unitsLimit: num(row.units_limit),
    costPerCase: num(row.cost_per_case),
    direct: false,
  };
}

export function buildSupplyEdges(dataset, { targetWeek, asOf, marketNodes = DEFAULT_MARKET_NODES } = {}) {
  const markets = [...new Set(dataset.tables.products.map(p => p.market))].sort();
  const edges = [];
  for (const lot of dataset.tables.stock) {
    for (const market of markets) {
      const version = activeProduct(dataset.tables.products, {
        sku: lot.sku,
        market,
        week: targetWeek,
        version: lot.version,
      });
      const label = labelStatusFor(dataset, lot, market, targetWeek, asOf);
      const node = marketNode(market, dataset.tables, marketNodes);
      const route = routeFor(dataset, lot.warehouse, node);
      const pack = version?.caseUnits ?? null;
      const blockers = [];
      if (!version) blockers.push('version_or_contract_not_effective');
      if (!label.firm) blockers.push(label.code);
      if (!route) blockers.push('no_transfer_route');
      edges.push({
        lot: lot.lot,
        warehouse: lot.warehouse,
        sku: lot.sku,
        version: lot.version,
        market,
        marketNode: node,
        caseUnits: pack,
        physicalUnits: num(lot.units),
        fromWeek: num(lot.from_week),
        label,
        route,
        firm: blockers.length === 0,
        conditional: !!version && !label.firm && !!label.conditionalWeek && !!route,
        blockers,
        conditionalWeek: label.conditionalWeek,
      });
    }
  }
  return edges;
}

function makeCaseCode(lot, market, index) {
  return `${lot}-${market}-C${String(index).padStart(2, '0')}`;
}

export function runTrial(dataset, forecasts, options = {}) {
  const asOf = options.asOf ?? resolveAsOf(dataset.tables);
  const targetWeek = options.targetWeek ?? Math.max(...dataset.tables.commerce.map(r => num(r.week))) + 1;
  const scenario = options.scenario ?? 'high';
  const shipWeek = options.shipWeek ?? asOf;
  const includeProposed = options.includeProposed ?? false;
  const marketNodes = options.marketNodes ?? DEFAULT_MARKET_NODES;

  const locks = buildPromoLocks(dataset, { asOf, includeProposed });
  const edges = buildSupplyEdges(dataset, { targetWeek, asOf, marketNodes });
  const lotRows = new Map(dataset.tables.stock.map(r => [r.lot, r]));

  const lotState = new Map();
  for (const lot of dataset.tables.stock) {
    const lockedUnits = locks.filter(l => l.lot === lot.lot && l.locked).reduce((s, l) => s + l.units, 0);
    const consumedUnits = locks.filter(l => l.lot === lot.lot && l.consumed).reduce((s, l) => s + l.units, 0);
    lotState.set(lot.lot, {
      lot: lot.lot,
      remainingUnits: num(lot.units) - lockedUnits - consumedUnits,
      lockedUnits,
      consumedUnits,
      physicalUnits: num(lot.units),
    });
  }

  const routeState = new Map();
  for (const route of dataset.tables.transfers) {
    routeState.set(`${route.from}->${route.to}`, { ...route, remainingUnits: num(route.units_limit), travelWeeks: num(route.travel_weeks), unitsLimit: num(route.units_limit), costPerCase: num(route.cost_per_case) });
  }

  const cases = [];
  const nonAdjustableCases = [];
  const commitments = [];
  const transferProposals = [];
  const lateOptions = [];
  const allocations = [];
  const approvalItems = [];
  const lateOptionKeys = new Set();

  function consumeRoute(routeKey, units) {
    if (!routeKey) return true;
    const state = routeState.get(routeKey);
    if (!state || state.remainingUnits < units) return false;
    state.remainingUnits -= units;
    return true;
  }

  // Reserve exact dealer/sample commitments and mark touched whole cases.
  for (const lock of locks.filter(l => l.locked)) {
    const lot = lotRows.get(lock.lot);
    const pack = lock.caseUnits;
    const route = routeFor(dataset, lot.warehouse, marketNode(lock.market, dataset.tables, marketNodes));
    const routeKey = route && !route.direct ? `${route.from}->${route.to}` : null;
    const transferCases = lock.touchedCases;
    const transferUnits = transferCases * (pack ?? 1);
    const routeFeasible = !routeKey || (routeState.get(routeKey)?.remainingUnits ?? 0) >= transferUnits;
    if (routeFeasible) consumeRoute(routeKey, transferUnits);

    const arrivalWeek = route ? shipWeek + route.travelWeeks : targetWeek;
    const latestShipWeek = route ? lock.byWeek - route.travelWeeks : lock.byWeek;
    const commitment = {
      promotion: lock.promotion,
      market: lock.market,
      lot: lock.lot,
      units: lock.units,
      touchedCases: lock.touchedCases,
      caseUnits: pack,
      dueWeek: lock.byWeek,
      route: routeKey ?? 'direct_or_same_node',
      transferUnits,
      routeFeasible,
      shipWeek,
      arrivalWeek,
      latestShipWeek,
      windowStatus: !routeFeasible
        ? 'transfer_capacity_gap'
        : arrivalWeek <= lock.byWeek
          ? 'window_feasible_if_dispatched_by_latest_ship_week'
          : 'late_for_commitment_week_from_current_ship_week',
      attributionPreserved: true,
      adjustable: false,
    };
    commitments.push(commitment);
    if (route && !route.direct) {
      transferProposals.push({
        kind: 'confirmed_commitment',
        promotion: lock.promotion,
        lot: lock.lot,
        sku: lock.sku,
        version: lock.version,
        market: lock.market,
        fromWarehouse: route.from,
        toWarehouse: route.to,
        cases: transferCases,
        units: transferUnits,
        shipWeek,
        travelWeeks: route.travelWeeks,
        arrivalWeek,
        latestShipWeek,
        cost: transferCases * route.costPerCase,
        meetsWeek: arrivalWeek <= lock.byWeek,
        status: arrivalWeek <= lock.byWeek ? 'locked_transport_needs_execution' : 'commitment_window_gap',
        approvalRequired: false,
        note: '批号归属和促销锁定不变；这里只提示履约运输窗口',
      });
    }
    if (!routeFeasible) approvalItems.push(`确认单 ${lock.promotion} 的路线整箱/产能不足，需要人工批准替代履约`);
    if (arrivalWeek > lock.byWeek) approvalItems.push(`确认单 ${lock.promotion} 按第${shipWeek}周发运将在第${arrivalWeek}周到，晚于第${lock.byWeek}周；需核查是否已有更早发运/在途证据或人工批准`);
  }

  // Aggregate multiple commitments on the same lot/market so physical cases
  // are counted once while every promotion attribution is retained.
  const aggregatedLocks = new Map();
  for (const lock of locks.filter(l => l.locked)) {
    const key = `${lock.lot}|${lock.market}|${lock.caseUnits}`;
    if (!aggregatedLocks.has(key)) {
      aggregatedLocks.set(key, { lot: lock.lot, market: lock.market, caseUnits: lock.caseUnits, units: 0, promotions: [], states: new Set(), sku: lock.sku, version: lock.version });
    }
    const agg = aggregatedLocks.get(key);
    agg.units += lock.units;
    agg.promotions.push(lock.promotion);
    agg.states.add(lock.reservationState);
  }
  for (const agg of aggregatedLocks.values()) {
    const fullCases = Math.floor(agg.units / agg.caseUnits);
    const touchedCases = Math.ceil(agg.units / agg.caseUnits);
    for (let i = 1; i <= touchedCases; i += 1) {
      const caseRecord = {
        caseCode: makeCaseCode(agg.lot, agg.market, i),
        lot: agg.lot,
        market: agg.market,
        sku: agg.sku,
        version: agg.version,
        caseUnits: agg.caseUnits,
        indexInDestinationPack: i,
        status: i <= fullCases ? 'locked_full' : 'locked_partial',
        adjustable: false,
        promotions: agg.promotions,
        promotion: agg.promotions.join('|'),
        reason: `${agg.promotions.join('、')} 为 ${[...agg.states].join('、')} 承诺/预案锁定；未取消前不可调`,
      };
      cases.push(caseRecord);
      nonAdjustableCases.push(caseRecord);
    }
  }

  const demandLines = [];
  const byMarketSku = new Map();
  for (const f of forecasts) {
    if (f.status === 'closed_window_not_forecast') continue;
    const key = `${f.market}|${f.requestedSku}`;
    if (!byMarketSku.has(key)) {
      byMarketSku.set(key, {
        market: f.market,
        sku: f.requestedSku,
        channels: [],
        low: 0,
        target: 0,
        high: 0,
        forecastRefs: [],
        substitution: f.substitution,
      });
    }
    const line = byMarketSku.get(key);
    line.channels.push(f.channel);
    line.low += f.range.low;
    line.high += f.range.high;
    line.target += f.range[scenario] ?? f.range.high;
    line.forecastRefs.push(`${f.channel}:${f.range.low}-${f.range.high}`);
  }
  for (const line of byMarketSku.values()) demandLines.push(line);

  function candidatesFor(market, sku) {
    return edges
      .filter(e => e.firm && e.market === market && e.sku === sku)
      .sort((a, b) => (a.label.availableWeek ?? 999) - (b.label.availableWeek ?? 999) || a.lot.localeCompare(b.lot));
  }

  function allocateFromCandidates(line, sku, unitsNeeded, { substitution = false, baseline = false } = {}) {
    let remainingNeed = unitsNeeded;
    const planned = [];
    for (const edge of candidatesFor(line.market, sku)) {
      if (remainingNeed <= 0) break;
      const state = lotState.get(edge.lot);
      const pack = edge.caseUnits;
      if (!pack) continue;
      const routeKey = edge.route.direct ? null : `${edge.route.from}->${edge.route.to}`;
      const arrivalWeek = shipWeek + edge.route.travelWeeks;
      const effectiveArrivalWeek = edge.route.direct ? Math.max(targetWeek, edge.label.availableWeek) : arrivalWeek;
      const meetsTargetWeek = effectiveArrivalWeek <= targetWeek && edge.label.availableWeek <= targetWeek;
      const lotCases = Math.floor(state.remainingUnits / pack);
      const routeCases = routeKey ? Math.floor(routeState.get(routeKey).remainingUnits / pack) : Number.POSITIVE_INFINITY;
      const wantedCases = Math.ceil(remainingNeed / pack);
      const feasibleCases = Math.max(0, Math.min(wantedCases, lotCases, routeCases));

      if (!meetsTargetWeek) {
        const lateKey = `${edge.lot}|${line.market}|${edge.sku}|${routeKey ?? 'direct'}`;
        if (!lateOptionKeys.has(lateKey) && feasibleCases > 0) {
          lateOptionKeys.add(lateKey);
          const latestShipWeek = targetWeek - edge.route.travelWeeks;
          const late = {
            kind: 'late_possible_transfer',
            market: line.market,
            forDemandSku: line.sku,
            lot: edge.lot,
            sku: edge.sku,
            version: edge.version,
            fromWarehouse: edge.warehouse,
            toWarehouse: edge.marketNode,
            route: routeKey ?? 'direct_or_same_node',
            travelWeeks: edge.route.travelWeeks,
            possibleCases: feasibleCases,
            possibleUnits: feasibleCases * pack,
            caseUnits: pack,
            shipWeek,
            arrivalWeek: effectiveArrivalWeek,
            latestShipWeek,
            meetsTargetWeek: false,
            approvalRequired: true,
            status: 'late_for_target_week',
            note: routeKey
              ? `第${shipWeek}周发运第${effectiveArrivalWeek}周才到，晚于目标第${targetWeek}周；若有第${latestShipWeek}周前已发运证据需人工确认`
              : '版本/贴标可用周晚于目标周',
          };
          lateOptions.push(late);
          approvalItems.push(`${late.market}/${late.forDemandSku} 可从 ${late.lot} 转 ${late.possibleCases} 箱；转仓需人工批准。${late.note}`);
          if (routeKey) transferProposals.push(late);
        }
        continue;
      }

      const casesToAllocate = feasibleCases;
      if (casesToAllocate === 0) continue;

      const qty = casesToAllocate * pack;
      if (routeKey && !consumeRoute(routeKey, qty)) continue;
      state.remainingUnits -= qty;

      const totalPackCases = Math.floor(state.physicalUnits / pack);
      const startIndex = totalPackCases - Math.floor((state.remainingUnits + qty) / pack) + 1;
      for (let i = 0; i < casesToAllocate; i += 1) {
        const index = startIndex + i;
        const caseRecord = {
          caseCode: makeCaseCode(edge.lot, line.market, index),
          lot: edge.lot,
          market: line.market,
          sku: edge.sku,
          version: edge.version,
          caseUnits: pack,
          indexInDestinationPack: index,
          status: 'suggested_allocation',
          adjustable: true,
          requiresManualApproval: !!routeKey,
          reason: substitution ? `替代 ${line.sku} 的试配建议` : `${line.sku} 首选需求试配`,
        };
        cases.push(caseRecord);
      }

      const latestShipWeek = targetWeek - edge.route.travelWeeks;
      const record = {
        market: line.market,
        demandSku: line.sku,
        shippedSku: edge.sku,
        shippedVersion: edge.version,
        lot: edge.lot,
        cases: casesToAllocate,
        units: qty,
        caseUnits: pack,
        substitution,
        baseline,
        shipWeek,
        arrivalWeek: effectiveArrivalWeek,
        latestShipWeek: edge.route.direct ? targetWeek : latestShipWeek,
        meetsTargetWeek,
        route: routeKey ?? 'direct_or_same_node',
        caseCodes: Array.from({ length: casesToAllocate }, (_, i) => makeCaseCode(edge.lot, line.market, startIndex + i)),
      };
      allocations.push(record);
      planned.push(record);
      remainingNeed -= qty;

      if (routeKey) {
        transferProposals.push({
          kind: 'trial_reallocation',
          ...record,
          fromWarehouse: edge.warehouse,
          toWarehouse: edge.marketNode,
          travelWeeks: edge.route.travelWeeks,
          cost: casesToAllocate * edge.route.costPerCase,
          status: record.meetsTargetWeek ? 'needs_manual_approval' : 'late_for_target_week_needs_manual_review',
          approvalRequired: true,
          note: '试配不会自动改调拨；整箱转仓需人工批准',
        });
        approvalItems.push(`建议将 ${edge.lot} 的 ${casesToAllocate} 箱 ${edge.sku}/${edge.version} 从 ${edge.warehouse} 转至 ${edge.marketNode}（${line.market}），需人工批准`);
      }
    }
    return Math.max(0, remainingNeed);
  }

  const coverage = new Map(demandLines.map(line => [`${line.market}|${line.sku}`, { ...line, allocatedUnits: 0, allocations: [], baselineGap: line.low, targetGap: line.target }]));
  const covFor = line => coverage.get(`${line.market}|${line.sku}`);

  function runPass(kind) {
    // Own-SKU baseline first for all markets/SKUs.
    for (const line of demandLines) {
      const cov = covFor(line);
      const need = kind === 'baseline' ? line.low - cov.allocatedUnits : line.target - cov.allocatedUnits;
      if (need <= 0) continue;
      const before = allocations.length;
      const gap = allocateFromCandidates(line, line.sku, need, { baseline: kind === 'baseline' });
      for (const a of allocations.slice(before)) {
        cov.allocatedUnits += a.units;
        cov.allocations.push(a);
      }
      if (kind === 'baseline') cov.baselineGap = gap;
      else cov.targetGap = Math.max(0, line.target - cov.allocatedUnits);
    }

    // Contractual + observed substitutes after own baseline is reserved.
    for (const line of demandLines) {
      const cov = covFor(line);
      const gapUnits = kind === 'baseline' ? Math.max(0, line.low - cov.allocatedUnits) : Math.max(0, line.target - cov.allocatedUnits);
      if (gapUnits <= 0) continue;
      let needUnits = gapUnits;
      for (const sub of line.substitution ?? []) {
        if (sub.direction !== 'identified' || sub.observedGrossUnits === 0) continue;
        const before = allocations.length;
        needUnits = allocateFromCandidates(line, sub.toSku, needUnits, { substitution: true, baseline: kind === 'baseline' });
        for (const a of allocations.slice(before)) {
          cov.allocatedUnits += a.units;
          cov.allocations.push(a);
        }
        const newGap = kind === 'baseline' ? Math.max(0, line.low - cov.allocatedUnits) : Math.max(0, line.target - cov.allocatedUnits);
        needUnits = newGap;
        if (kind === 'baseline') cov.baselineGap = newGap;
        else cov.targetGap = newGap;
        if (newGap === 0) break;
      }
      if ((kind === 'baseline' ? cov.baselineGap : cov.targetGap) > 0) {
        const unknown = (line.substitution ?? []).filter(s => s.direction === 'unknown');
        if (unknown.length) {
          approvalItems.push(`${line.market}/${line.sku} 仍有缺口；合同替代方向 ${unknown.map(u => u.toSku).join('、')} 缺少配对观察，不能自动试配`);
        }
      }
    }
  }

  runPass('baseline');
  if (scenario === 'high') runPass('upside');
  else {
    for (const cov of coverage.values()) cov.targetGap = Math.max(0, cov.low - cov.allocatedUnits);
  }

  const gaps = [...coverage.values()]
    .filter(cov => cov.targetGap > 0)
    .map(cov => ({
      market: cov.market,
      requestedSku: cov.sku,
      scenario,
      requiredUnits: cov.target,
      allocatedUnits: cov.allocatedUnits,
      gapUnits: cov.targetGap,
      forecastRange: { low: cov.low, high: cov.high },
      channels: cov.channels,
    }));

  // Conditional label/version options for unresolved gaps.
  const conditionalOptions = [];
  for (const gap of gaps) {
    for (const edge of edges.filter(e => e.conditional && e.market === gap.market && (e.sku === gap.requestedSku || (forecasts.find(f => f.market === gap.market && f.requestedSku === gap.requestedSku)?.substitution ?? []).some(s => s.toSku === e.sku && s.direction === 'identified')))) {
      const state = lotState.get(edge.lot);
      conditionalOptions.push({
        market: edge.market,
        forRequestedSku: gap.requestedSku,
        lot: edge.lot,
        sku: edge.sku,
        version: edge.version,
        conditionalWeek: edge.conditionalWeek,
        labelCode: edge.label.code,
        labelDetail: edge.label.detail,
        remainingUnitsNow: Math.max(0, state.remainingUnits),
        caseUnits: edge.caseUnits,
        note: '条件供给未计入确定试配；需要新的 cleared 事实和人工转仓批准',
      });
    }
  }

  const routeBoard = dataset.tables.transfers.map(route => {
    const key = `${route.from}->${route.to}`;
    const state = routeState.get(key);
    const destinationMarkets = [...new Set(edges.filter(e => e.route && !e.route.direct && e.route.from === route.from && e.route.to === route.to).map(e => e.market))];
    const caseCapacities = [];
    for (const market of destinationMarkets) {
      for (const product of allActiveProducts(dataset.tables.products, { market, week: targetWeek })) {
        caseCapacities.push({
          market,
          sku: product.sku,
          version: product.version,
          caseUnits: product.caseUnits,
          maxWholeCasesByUnitLimit: Math.floor(num(route.units_limit) / product.caseUnits),
        });
      }
    }
    return {
      route: key,
      travelWeeks: num(route.travel_weeks),
      unitsLimit: num(route.units_limit),
      remainingUnitsAfterPlan: state?.remainingUnits ?? null,
      costPerCase: num(route.cost_per_case),
      caseCapacities,
    };
  });

  const groups = buildGroups(dataset, [...coverage.values()], allocations, edges);
  const sharedLotEffects = buildSharedLotEffects(edges, lotState, allocations);
  const caseSummary = [...new Set(dataset.tables.products.map(p => p.market))].map(market => ({
    market,
    lockedCases: nonAdjustableCases.filter(c => c.market === market).length,
    suggestedCases: cases.filter(c => c.market === market && c.status === 'suggested_allocation').length,
    substitutionCases: allocations.filter(a => a.market === market && a.substitution).reduce((s, a) => s + a.cases, 0),
    onTimeCases: allocations.filter(a => a.market === market && a.meetsTargetWeek).reduce((s, a) => s + a.cases, 0),
    latePossibleCases: lateOptions.filter(o => o.market === market).reduce((s, o) => s + o.possibleCases, 0),
  }));
  const nextEdges = buildSupplyEdges(dataset, { targetWeek: targetWeek + 1, asOf, marketNodes });
  const nextWeekSharedLotEffects = buildSharedLotEffects(nextEdges, lotState, []);
  const labelVersionWatch = buildLabelVersionWatch(dataset, edges, nextEdges, targetWeek);

  return {
    meta: { asOf, targetWeek, scenario, shipWeek, includeProposed },
    locks,
    commitments,
    cases,
    nonAdjustableCases,
    caseSummary,
    allocations,
    transferProposals,
    lateOptions,
    gaps,
    conditionalOptions,
    labelVersionWatch,
    nextWeekSharedLotEffects,
    routeBoard,
    groups,
    sharedLotEffects,
    approvalItems: [...new Set(approvalItems)],
  };
}

function buildLabelVersionWatch(dataset, currentEdges, nextEdges, targetWeek) {
  const alerts = [];
  const lots = [...new Set(currentEdges.map(e => e.lot))];
  for (const lot of lots) {
    const currentForLot = currentEdges.filter(e => e.lot === lot);
    const nextForLot = nextEdges.filter(e => e.lot === lot);
    for (const current of currentForLot) {
      const next = nextForLot.find(e => e.market === current.market);
      if (current.firm) {
        const blockedOther = currentForLot.filter(e => !e.firm);
        for (const blocked of blockedOther) {
          const nextMatch = nextForLot.find(e => e.market === blocked.market);
          alerts.push({
            lot,
            shippableNowMarket: current.market,
            shippableNowWeek: targetWeek,
            blockedMarket: blocked.market,
            currentBlockers: blocked.blockers,
            nextWeekStatus: nextMatch?.firm
              ? `firm_from_week_${targetWeek + 1}`
              : nextMatch?.conditional
                ? `conditional_week_${nextMatch.conditionalWeek}_${nextMatch.label.code}`
                : (nextMatch?.blockers ?? []).join(',') || 'unavailable',
            nextWeekBlockers: nextMatch?.blockers ?? [],
            statement: `${lot} 第${targetWeek}周可按生效版本/贴标发 ${current.market}；${blocked.market} 尚不可发，下一观察：${nextMatch?.label.detail ?? '无下一周供给结论'}`,
          });
        }
      }
    }
  }
  // Deduplicate identical lot/market pairs generated by multiple firm markets.
  const seen = new Set();
  return alerts.filter(a => {
    const key = `${a.lot}|${a.shippableNowMarket}|${a.blockedMarket}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildGroups(dataset, coverage, allocations, edges) {
  const markets = [...new Set(dataset.tables.products.map(p => p.market))];
  const groups = [];
  for (const market of markets) {
    const skus = [...new Set(dataset.tables.products.filter(p => p.market === market).map(p => p.sku))];
    const parent = new Map(skus.map(sku => [sku, sku]));
    const find = x => (parent.get(x) === x ? x : find(parent.get(x)));
    const union = (a, b) => { if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b)); };
    for (const p of dataset.tables.products.filter(p => p.market === market)) {
      for (const target of splitList(p.allowed_substitute)) union(p.sku, target);
    }
    const byRoot = new Map();
    for (const sku of skus) {
      const root = find(sku);
      if (!byRoot.has(root)) byRoot.set(root, []);
      byRoot.get(root).push(sku);
    }
    for (const [root, members] of byRoot) {
      const cov = coverage.filter(c => c.market === market && members.includes(c.sku));
      const allocs = allocations.filter(a => a.market === market && members.includes(a.demandSku));
      groups.push({
        market,
        groupKey: `${market}:${members.sort().join('+')}`,
        members,
        forecastLowUnits: cov.reduce((s, c) => s + c.low, 0),
        forecastHighUnits: cov.reduce((s, c) => s + c.high, 0),
        plannedUnits: allocs.reduce((s, a) => s + a.units, 0),
        gapUnits: cov.reduce((s, c) => s + Math.max(0, c.targetGap ?? 0), 0),
        lots: [...new Set(allocs.map(a => a.lot))],
        note: '按当地替代合同组成需求组统一试配，不按每个 SKU 各算互不相干的补货量',
      });
    }
  }
  return groups;
}

function buildSharedLotEffects(edges, lotState, allocations) {
  const result = [];
  for (const [lot, state] of lotState) {
    const lotEdges = edges.filter(e => e.lot === lot);
    const markets = new Set(lotEdges.map(e => e.market));
    if (markets.size < 2) continue;
    const allocatedByMarket = new Map();
    for (const a of allocations.filter(x => x.lot === lot)) {
      allocatedByMarket.set(a.market, (allocatedByMarket.get(a.market) ?? 0) + a.units);
    }
    result.push({
      lot,
      physicalUnits: state.physicalUnits,
      lockedUnits: state.lockedUnits,
      remainingUnits: state.remainingUnits,
      allocatedByMarket: Object.fromEntries(allocatedByMarket),
      firmMarkets: lotEdges.filter(e => e.firm).map(e => ({ market: e.market, availableWeek: e.label.availableWeek, route: e.route.direct ? 'direct' : `${e.route.from}->${e.route.to}:${e.route.travelWeeks}w` })),
      conditionalMarkets: lotEdges.filter(e => e.conditional).map(e => ({ market: e.market, conditionalWeek: e.conditionalWeek, code: e.label.code })),
      effect: '同一批实物分配给一个市场后，会减少另一市场可试配量；转仓建议必须人工批准',
    });
  }
  return result;
}
