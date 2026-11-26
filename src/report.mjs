import { loadDataset } from './io.mjs';
import { validateDataset } from './validate.mjs';
import { buildDemandObservations, forecastAll, allUnknownDirections } from './demand.mjs';
import { resolveAsOf, runBacktest, buildEntryCorrections, verifyPromoRefunds, summarizeActualWeek } from './review.mjs';
import { runTrial } from './allocate.mjs';
import { toCases } from './products.mjs';

export async function buildReport(options = {}) {
  const dataDir = options.dataDir;
  const dataset = await loadDataset(dataDir);
  validateDataset(dataset);
  const asOf = options.asOf ?? resolveAsOf(dataset.tables);
  const latestSalesWeek = Math.max(...dataset.tables.commerce.map(r => Number(r.week)));
  const targetWeek = options.targetWeek ?? latestSalesWeek + 1;
  const shipWeek = options.shipWeek ?? asOf;
  const lookback = options.lookback ?? null;

  const observations = buildDemandObservations(dataset, { asOf });
  const forecasts = forecastAll(dataset, observations, { targetWeek, lookback });
  const unknownDirections = allUnknownDirections(forecasts);
  const backtest = runBacktest(dataset, { asOf, lookback });
  const corrections = buildEntryCorrections(dataset, { week: options.reviewWeek ?? latestSalesWeek, asOf, lookback });
  const promoRefundChecks = verifyPromoRefunds(dataset, { asOf });
  const naiveComparison = buildNaiveComparison(dataset, forecasts, latestSalesWeek, asOf);
  const trapCell = observations.filter(o => o.substitutedOutUnits > 0).sort((a, b) => b.week - a.week)[0];
  const latestStockoutTrap = trapCell ? {
    week: trapCell.week,
    market: trapCell.market,
    channel: trapCell.channel,
    requestedSku: trapCell.sku,
    requestedUnits: trapCell.requestedUnits,
    sameChoiceUnits: trapCell.sameChoiceUnits,
    substitutedOutUnits: trapCell.substitutedOutUnits,
    knownRefundUnits: trapCell.knownRefundUnits,
    shippedBySku: trapCell.grossShippedBySku,
    visibility: trapCell.visibility,
  } : null;

  const trialOptions = { asOf, targetWeek, shipWeek, includeProposed: options.includeProposed ?? false };
  const trial = runTrial(dataset, forecasts, { ...trialOptions, scenario: options.scenario ?? 'high' });
  const trialLow = runTrial(dataset, forecasts, { ...trialOptions, scenario: 'low' });
  const latestShipTrial = runTrial(dataset, forecasts, { ...trialOptions, shipWeek: targetWeek - 1, scenario: options.scenario ?? 'high' });

  return {
    meta: {
      tool: 'tea-demand-trial',
      dataDir: dataset.root,
      asOf,
      targetWeek,
      shipWeek,
      latestSalesWeek,
      reviewWeek: options.reviewWeek ?? latestSalesWeek,
      returnWindowRule: '发货周 + 2 为观察截止周；asOf >= week+2 才核对净履约',
      versionRule: '同 SKU/market 的版本区间为 from_week 至下一版本 from_week-1',
    },
    forecasts,
    unknownDirections,
    backtest,
    corrections,
    promoRefundChecks,
    naiveComparison,
    latestStockoutTrap,
    trial,
    trialLow,
    latestShipTrial: {
      shipWeek: targetWeek - 1,
      gaps: latestShipTrial.gaps,
      approvalItems: latestShipTrial.approvalItems,
      transferProposals: latestShipTrial.transferProposals.filter(p => p.kind === 'trial_reallocation'),
    },
    trialRange: {
      low: { gaps: trialLow.gaps, groups: trialLow.groups, allocations: trialLow.allocations.length },
      high: { gaps: trial.gaps, groups: trial.groups, allocations: trial.allocations.length },
    },
  };
}

const fmtRange = r => (r ? `${r.low}–${r.high}` : '-');

function buildNaiveComparison(dataset, forecasts, week, asOf) {
  const actual = summarizeActualWeek(dataset, week, asOf);
  return actual.requested.map(cell => {
    const forecast = forecasts.find(f => f.market === cell.market && f.channel === cell.channel && f.requestedSku === cell.requestedSku);
    const naiveShippedUnits = actual.shippedVersions
      .filter(s => s.market === cell.market && s.channel === cell.channel && s.shippedSku === cell.requestedSku)
      .reduce((sum, s) => sum + s.grossUnits, 0);
    const pack = forecast?.caseUnits;
    return {
      week,
      market: cell.market,
      channel: cell.channel,
      requestedSku: cell.requestedSku,
      naiveShippedUnits,
      naiveWholeCases: toCases(naiveShippedUnits, pack),
      requestedPreferredUnits: cell.requestedUnits,
      substitutedOutUnits: cell.substitutedOutUnits,
      knownRefundUnits: cell.knownRefundUnits,
      correctedRange: forecast?.range ?? null,
      correctedHighCases: toCases(forecast?.range.high ?? 0, pack),
      visibility: cell.visibility,
      explanation: cell.substitutedOutUnits > 0
        ? '上周实发包装把首选缺货掩盖成了替代品销量；若只按 shipped 分货，最容易缺货的首选包装会分得最少'
        : '该周没有明显跨 SKU 替代，可作为首选包装的直接销售证据',
    };
  });
}

export function renderMarkdown(report) {
  const lines = [];
  const push = (...xs) => lines.push(...xs);
  push('# 黑茶需求分析与整箱试配报告', '');
  push(`- 资料目录：\`${report.meta.dataDir}\``);
  push(`- 信息截止周 asOf：**${report.meta.asOf}**；预测目标周：**${report.meta.targetWeek}**；试配假定发运周：**${report.meta.shipWeek}**`);
  push(`- 退货口径：${report.meta.returnWindowRule}`);
  push(`- 版次口径：${report.meta.versionRule}`, '');

  push('## 1. 首选需求预测：为什么拆成“首选”和“替代”', '');
  push('| 市场 | 渠道 | 本来想买 SKU | 目标生效版本/克数 | 首选需求区间 | 观察期后净需求区间 | 置信 | 时窗 |');
  push('|---|---|---:|---|---:|---:|---|---|');
  for (const f of report.forecasts) {
    if (f.status === 'closed_window_not_forecast') {
      push(`| ${f.market} | ${f.channel} | ${f.requestedSku} | - | 不预测：closed | - | - | 第${f.targetWeek}周无可售/缺货可见性 |`);
      continue;
    }
    push(`| ${f.market} | ${f.channel} | ${f.requestedSku} | ${f.preferredVersionAtTarget}/${f.gramsAtTarget}g | ${fmtRange(f.range)} | ${fmtRange(f.netRange)} | ${f.confidence} | ${f.window.fromWeek}..${f.window.toWeek}，用周 ${f.window.weeksUsed.join(',')} |`);
  }
  push('');

  for (const f of report.forecasts) {
    push(`### ${f.market}/${f.channel}/${f.requestedSku} → ${f.preferredVersionAtTarget ?? '无生效版本'}`);
    push(`- 录入订单中本来想买它：**${f.observedRequestedUnits}** 单位；坚持收到本 SKU：${f.sameChoiceUnits}；发出替代：${f.substitutedOutUnits}。`);
    if (f.evidenceSummary) push(`- 可见性证据：充足/近充足周 ${f.evidenceSummary.ampleLikeWeeks.join(',') || '无'}（首选中位数 ${f.evidenceSummary.ampleLikeMedianRequestedUnits ?? '-'}）；可见缺货周 ${f.evidenceSummary.visibleShortageWeeks.join(',') || '无'}（首选中位数 ${f.evidenceSummary.visibleShortageMedianRequestedUnits ?? '-'}）。`);
    if (f.versionChangeAcrossHistory) push('- ⚠️ 历史中存在旧克数/版次，目标周已换版；SKU 不变但版次需求需在下一周真实销售后纠正。');
    if (f.window.excludedWeeks.length) {
      for (const e of f.window.excludedWeeks) push(`- 第${e.week}周已排除且不补销量：${e.reason === 'closed_window' ? 'weekly-stock 标记 closed' : '无可售时长、无可见缺货页、无有效观察'}。`);
    }
    for (const s of f.substitution) {
      push(`- 替代方向 **${f.requestedSku} → ${s.toSku}**：${s.direction === 'identified' ? '可识别' : s.direction === 'unknown' ? '无法识别' : '合同/版次不可用'}；配对 ${s.observedOrderCount} 单/${s.observedGrossUnits} 单位，总体请求占比 ${s.aggregateShareOfRequested ?? '-'}，缺货/混合窗口占比 ${s.stockoutWindowShare ?? '-'}，近充足窗口占比 ${s.ampleWindowShare ?? 0}（严格充足 ${s.strictAmpleWindowShare ?? 0}）；已知退款 ${s.knownRefundedUnits}，净保留 ${s.netRetainedUnits}，保留率 ${s.retainedRate ?? '-'}。`);
      for (const reason of s.reasons) push(`  - 原因：${reason}`);
    }
    push('');
  }

  push('## 2. 为什么不能只按上周“实发包装”补货', '');
  push('| 周 | 市场 | 渠道 | 首选 | 朴素 shipped 量/箱 | 本来想买量 | 被替代量 | 已知退款 | 修正预测区间 | 高情景整箱 |');
  push('|---:|---|---|---|---:|---:|---:|---:|---|---:|');
  for (const n of report.naiveComparison) {
    push(`| ${n.week} | ${n.market} | ${n.channel} | ${n.requestedSku} | ${n.naiveShippedUnits}/${n.naiveWholeCases ?? '-'}箱 | ${n.requestedPreferredUnits} | ${n.substitutedOutUnits} | ${n.knownRefundUnits} | ${fmtRange(n.correctedRange)} | ${n.correctedHighCases ?? '-'}箱 |`);
  }
  push('');
  for (const n of report.naiveComparison.filter(x => x.substitutedOutUnits > 0)) push(`- ${n.market} 第${n.week}周：${n.explanation}。`);
  if (report.latestStockoutTrap) {
    const t = report.latestStockoutTrap;
    push(`- 最近一个典型缺货替代周是第${t.week}周 ${t.market}/${t.channel}：本来想买 ${t.requestedSku} 的有 ${t.requestedUnits} 单位，${t.substitutedOutUnits} 单位被换包装；当周按实发 SKU 统计为 ${JSON.stringify(t.shippedBySku)}。只按这个数字分货会把 ${t.requestedSku} 判成滞销，但订单首选字段和可见缺货时长给出相反证据。`);
  }
  push('');

  push('## 3. 无法识别替代方向的原因', '');
  if (!report.unknownDirections.length) push('- 所有当地合同替代方向均有配对观察。');
  for (const u of report.unknownDirections) push(`- ${u.market}/${u.channel}：${u.fromSku} → ${u.toSku}。${u.reasons.join('；')}`);
  push('');

  push('## 4. 各周当时可售量回看与退货净履约', '');
  push(`- 已评分 ${report.backtest.summary.scoredCells} 个市场/渠道/SKU 单元、${report.backtest.summary.scoredWeeks} 周；首选需求区间覆盖率 ${report.backtest.summary.requestedCoverage ?? '-'}。`);
  push(`- 已过两个完整周观察期并核对净履约：${report.backtest.summary.matureVerified}；退货窗口未满：${report.backtest.summary.pendingReturnWindows}。`, '');
  push('| 周 | 市场 | 渠道 | SKU | 当时可售/窗口 | 预测区间 | 实际首选 | 已知退款 | 实际净履约 | 状态 | 纠正 |');
  push('|---:|---|---|---|---|---:|---:|---:|---:|---|---|');
  for (const r of report.backtest.results) {
    const av = (r.availabilityAtOrigin ?? []).map(x => `${x.version}:期初${x.openingUnits}/${x.window}/known${x.knownWeek}`).join('；') || '-';
    push(`| ${r.targetWeek} | ${r.market} | ${r.channel} | ${r.requestedSku} | ${av} | ${r.forecastLow === undefined ? '-' : `${r.forecastLow}-${r.forecastHigh}`} | ${r.actualRequestedUnits ?? '-'} | ${r.actualKnownRefundUnits ?? '-'} | ${r.actualNetUnits ?? '-'} | ${r.status} | ${r.quantityCorrection ?? r.reason ?? ''} |`);
  }
  push('');

  if (report.promoRefundChecks.length) {
    push('### 促销错发退款核验', '');
    for (const p of report.promoRefundChecks) {
      push(`- ${p.order}（${p.market} 第${p.week}周，${p.units} 单位，${p.reasonClass}${p.promotionId ? `/${p.promotionId}` : ''}）：${p.verification}。${p.promoSampleRelease}。`);
    }
    push('');
  }

  push(`## 5. 第 ${report.corrections.week} 周录入后的量/版次纠正`, '');
  if (report.corrections.status === 'awaiting_real_sales') {
    push(`- ${report.corrections.message}；可使用 \`npm run plan -- enter --file examples/intake-week6.json\` 录入工作副本。`);
  } else {
    for (const c of report.corrections.corrections) {
      if (c.type === 'quantity') push(`- 量：${c.market}/${c.channel}/${c.requestedSku} 原区间 ${fmtRange(c.priorRange)}，实际首选 ${c.actualRequestedUnits}，净 ${c.actualNetUnits}。${c.action}`);
      if (c.type === 'version') push(`- 版次：${c.action}`);
    }
    if (!report.corrections.corrections.length) push('- 已录入记录均在预测区间和版次生效表内。');
  }
  push('');

  const t = report.trial;
  push(`## 6. 整箱试配（${t.meta.scenario} 情景；低情景缺口见 JSON）`, '');
  push(`- 同一发运假设下，低情景缺口：${report.trialLow.gaps.length ? report.trialLow.gaps.map(g => `${g.market}/${g.requestedSku} 缺 ${g.gapUnits} 单位`).join('；') : '无'}。`);
  push('### 6.1 已确认促销/样品：箱归属锁定，不能因预测挪动', '');
  push('| 促销 | 市场 | 批号 | SKU/版本 | 需求周 | 锁定单位 | 箱规格 | 触及整箱 | 发运/到仓 | 窗口 |');
  push('|---|---|---|---|---:|---:|---:|---:|---|---|');
  for (const c of t.commitments) {
    push(`| ${c.promotion} | ${c.market} | ${c.lot} | ${t.locks.find(l => l.promotion === c.promotion)?.sku}/${t.locks.find(l => l.promotion === c.promotion)?.version} | ${c.dueWeek} | ${c.units} | ${c.caseUnits} | ${c.touchedCases} | 第${c.shipWeek}周发/第${c.arrivalWeek}周到；最晚第${c.latestShipWeek}周发 | ${c.windowStatus} |`);
  }
  push('');
  push('#### 库管不可调箱清单', '');
  for (const c of t.nonAdjustableCases) push(`- \`${c.caseCode}\`：${c.status}，${c.reason}`);
  if (!t.nonAdjustableCases.length) push('- 无');
  push('');
  push('| 市场 | 锁定不可调箱 | 建议箱 | 其中替代箱 | 准时箱 | 迟到可选箱 |');
  push('|---|---:|---:|---:|---:|---:|');
  for (const c of t.caseSummary) push(`| ${c.market} | ${c.lockedCases} | ${c.suggestedCases} | ${c.substitutionCases} | ${c.onTimeCases} | ${c.latePossibleCases} |`);
  push('');

  push('### 6.2 统一需求组（替代把两个 SKU 连在一起）', '');
  push('| 市场 | 需求组 | 低量 | 高量 | 高情景已配整箱单位 | 高情景缺口 | 动用批号 |');
  push('|---|---|---:|---:|---:|---:|---|');
  for (const g of t.groups) push(`| ${g.market} | ${g.groupKey} | ${g.forecastLowUnits} | ${g.forecastHighUnits} | ${g.plannedUnits} | ${g.gapUnits} | ${g.lots.join(',') || '-'} |`);
  push('');

  push('### 6.3 试配建议与需人工批准的转仓', '');
  push('| 市场 | 为了首选 | 实发 | 批号/版本 | 箱数 | 单位 | 替代 | 路线 | 到目标周 | 箱号 | 状态 |');
  push('|---|---|---|---|---:|---:|---|---|---|---|---|');
  for (const a of t.allocations) {
    const p = t.transferProposals.find(x => x.kind === 'trial_reallocation' && x.caseCodes?.join('|') === a.caseCodes.join('|'));
    push(`| ${a.market} | ${a.demandSku} | ${a.shippedSku} | ${a.lot}/${a.shippedVersion} | ${a.cases} | ${a.units} | ${a.substitution ? '是' : '否'} | ${a.route} | ${a.meetsTargetWeek ? '是' : '否'} | ${a.caseCodes.join(' ')} | ${p?.status ?? 'direct'} |`);
  }
  push('');
  if (t.lateOptions.length) {
    push('**赶不上目标周的可选整箱/到仓窗口**');
    for (const o of t.lateOptions) push(`- ${o.market}/${o.forDemandSku}：${o.lot} ${o.sku}/${o.version} 可试配 ${o.possibleCases} 箱/${o.possibleUnits} 单位；${o.note}。`);
    push('');
  }
  push(`若能证明第 ${report.latestShipTrial.shipWeek} 周（EU→FR 的最晚发运周）已发运，同口径缺口为：${report.latestShipTrial.gaps.length ? report.latestShipTrial.gaps.map(g => `${g.market}/${g.requestedSku} ${g.gapUnits}单位`).join('；') : '无'}。这仍需人工确认在途/发运证据。`);
  push('');
  for (const item of t.approvalItems) push(`- 人工批准项：${item}`);
  push('');

  push('### 6.4 缺口、贴标延迟与跨市场牵连', '');
  if (!t.gaps.length) push('- 高情景也可由确定供给和已观察方向覆盖（整箱可能造成少量多配）。');
  for (const g of t.gaps) push(`- 缺口：${g.market}/${g.requestedSku} 需 ${g.requiredUnits}，已配 ${g.allocatedUnits}，缺 ${g.gapUnits} 单位（预测 ${fmtRange(g.forecastRange)}）。`);
  for (const c of t.conditionalOptions) push(`- 条件供给：${c.lot} ${c.sku}/${c.version} 对 ${c.market} 最早第${c.conditionalWeek}周；${c.labelDetail}；未计入确定试配。`);
  const labelAlerts = t.labelVersionWatch.filter(w => w.nextWeekStatus.includes('label_delayed') || w.nextWeekStatus.includes('label_awaiting') || w.currentBlockers.some(b => b.includes('label_delayed') || b.includes('label_awaiting')));
  for (const w of labelAlerts) push(`- 贴标延迟：${w.statement}；下一周状态：${w.nextWeekStatus}。`);
  const versionAlerts = t.labelVersionWatch.filter(w => !labelAlerts.includes(w));
  for (const w of versionAlerts) push(`- 版次/市场限制：${w.lot} 对 ${w.blockedMarket} 当前不可发（${w.currentBlockers.join(',')}）；下一周：${w.nextWeekStatus}。`);
  for (const s of t.sharedLotEffects) push(`- 共享批 ${s.lot}：实物 ${s.physicalUnits}，锁定 ${s.lockedUnits}，当前剩余 ${s.remainingUnits}，已分 ${JSON.stringify(s.allocatedByMarket)}；确定市场 ${JSON.stringify(s.firmMarkets)}，条件市场 ${JSON.stringify(s.conditionalMarkets)}。${s.effect}`);
  push('');

  push('### 6.5 路线整箱能力', '');
  for (const r of t.routeBoard) {
    const caps = r.caseCapacities.map(c => `${c.market}/${c.sku}/${c.version}:${c.maxWholeCasesByUnitLimit}箱(${c.caseUnits}/箱)`).join('；');
    push(`- ${r.route}：${r.travelWeeks} 周，单位上限 ${r.unitsLimit}，试配后剩余 ${r.remainingUnitsAfterPlan}，每箱成本 ${r.costPerCase}。整箱上限：${caps}`);
  }
  push('');
  push('> 本报告所有转仓都只是试配/说明；confirmed 批号归属不变，实际转仓和贴标未 cleared 的发运必须人工批准。');
  return lines.join('\n');
}
