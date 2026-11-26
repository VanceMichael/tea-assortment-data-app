import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { loadDataset, initWorkspace, enterRecords, packageRoot } from '../src/io.mjs';
import { activeProduct } from '../src/products.mjs';
import { buildDemandObservations, forecastAll } from '../src/demand.mjs';
import { runBacktest, buildEntryCorrections, verifyPromoRefunds } from '../src/review.mjs';
import { runTrial, buildPromoLocks, labelStatusFor } from '../src/allocate.mjs';

const dataset = await loadDataset(path.join(packageRoot, 'fixtures'));
const asOf = 6;

test('版次按市场生效周解释：DE 第5周换 v2，FR 第6周仍是 v1', () => {
  assert.equal(activeProduct(dataset.tables.products, { sku: 'T1', market: 'DE', week: 4 }).version, 'v1');
  assert.equal(activeProduct(dataset.tables.products, { sku: 'T1', market: 'DE', week: 5 }).version, 'v2');
  assert.equal(activeProduct(dataset.tables.products, { sku: 'T1', market: 'FR', week: 6 }).version, 'v1');
  assert.equal(activeProduct(dataset.tables.products, { sku: 'T1', market: 'FR', week: 7 }).version, 'v2');
  assert.equal(activeProduct(dataset.tables.products, { sku: 'T1', market: 'FR', week: 6, version: 'v2' }), null);
});

test('订单区分首选、实发版本和实际退款商品', () => {
  const observations = buildDemandObservations(dataset, { asOf });
  const cell = observations.find(o => o.week === 4 && o.market === 'DE' && o.channel === 'direct' && o.sku === 'T1');
  assert.equal(cell.requestedUnits, 24);
  assert.equal(cell.sameChoiceUnits, 0);
  assert.equal(cell.substitutedOutUnits, 24);
  assert.equal(cell.flows.T2.grossUnits, 24);
  assert.equal(cell.flows.T2.refundedUnits, 24);
  assert.equal(cell.flows.T2.netUnits, 0);
  assert.deepEqual(cell.refunds.map(r => [r.shippedSku, r.shippedVersion, r.reasonClass]), [['T2', 'v1', 'replacement']]);
});

test('closed 且无可售/无可见缺货页的 FR 第4周不被补造需求', () => {
  const observations = buildDemandObservations(dataset, { asOf: 4 });
  const cell = observations.find(o => o.week === 4 && o.market === 'FR' && o.sku === 'T1');
  assert.equal(cell.visibility, 'closed_no_observation');
  assert.equal(cell.closed, true);

  const forecasts = forecastAll(dataset, observations, { targetWeek: 4, originWeek: 4 });
  const forecast = forecasts.find(f => f.market === 'FR' && f.requestedSku === 'T1');
  assert.equal(forecast.status, 'closed_window_not_forecast');
});

test('预测给出范围、已识别方向以及无法识别的反向替代原因', () => {
  const observations = buildDemandObservations(dataset, { asOf });
  const forecasts = forecastAll(dataset, observations, { targetWeek: 6 });
  const deT1 = forecasts.find(f => f.market === 'DE' && f.requestedSku === 'T1');
  assert.ok(deT1.range.low > 0 && deT1.range.high >= deT1.range.low);
  const direction = deT1.substitution.find(s => s.toSku === 'T2');
  assert.equal(direction.direction, 'identified');
  assert.ok(direction.observedGrossUnits >= 260);
  assert.ok(direction.knownRefundedUnits >= 150);

  const unknown = forecasts.flatMap(f => f.unknownDirections);
  assert.ok(unknown.some(u => u.market === 'DE' && u.fromSku === 'T2' && u.toSku === 'T1'));
  assert.ok(unknown.some(u => u.market === 'FR' && u.fromSku === 'T3' && u.toSku === 'T1'));
  assert.match(unknown[0].reasons.join(), /配对订单/);
});

test('退货观察期：第4周在 asOf=6 已成熟，第5周仍待观察', () => {
  const backtest = runBacktest(dataset, { asOf: 6 });
  const week4DeT1 = backtest.results.find(r => r.targetWeek === 4 && r.market === 'DE' && r.requestedSku === 'T1');
  assert.equal(week4DeT1.mature, true);
  assert.equal(week4DeT1.actualRequestedUnits, 24);
  assert.equal(week4DeT1.actualNetUnits, 0);

  const week5 = backtest.results.find(r => r.targetWeek === 5 && r.market === 'DE' && r.requestedSku === 'T1');
  assert.equal(week5.mature, false);
  assert.equal(week5.status, 'return_window_open');
});

test('confirmed 促销箱不可调，proposed 不锁定，取消后才释放', () => {
  const locks = buildPromoLocks(dataset, { asOf });
  assert.deepEqual(locks.map(l => [l.promotion, l.locked, l.adjustable]), [
    ['P1', true, false],
    ['P2', true, false],
    ['P3', false, true],
  ]);

  const cancelledTables = {
    ...dataset.tables,
    promos: dataset.tables.promos.map(p => (p.promotion === 'P2' ? { ...p, state: 'cancelled' } : p)),
  };
  const cancelled = buildPromoLocks({ ...dataset, tables: cancelledTables }, { asOf });
  const p2 = cancelled.find(l => l.promotion === 'P2');
  assert.equal(p2.locked, false);
  assert.equal(p2.released, true);
});

test('贴标延迟：L1 第6周确定可发 DE，FR 只给到第7周条件预期', () => {
  const l1 = dataset.tables.stock.find(s => s.lot === 'L1');
  const de = labelStatusFor(dataset, l1, 'DE', 6, 6);
  const fr6 = labelStatusFor(dataset, l1, 'FR', 6, 6);
  const fr7 = labelStatusFor(dataset, l1, 'FR', 7, 6);
  assert.equal(de.firm, true);
  assert.equal(fr6.firm, false);
  assert.equal(fr6.code, 'label_delayed_not_cleared');
  assert.equal(fr7.firm, false);
  assert.equal(fr7.conditionalWeek, 7);
  assert.match(fr7.detail, /没有新的 cleared 事实/);
});

test('试配按替代组联合分配并保留锁定箱；发运周影响到仓缺口', () => {
  const observations = buildDemandObservations(dataset, { asOf });
  const forecasts = forecastAll(dataset, observations, { targetWeek: 6 });
  const feasible = runTrial(dataset, forecasts, { asOf, targetWeek: 6, shipWeek: 5, scenario: 'high' });

  assert.ok(feasible.nonAdjustableCases.some(c => c.caseCode === 'L2-FR-C01' && c.adjustable === false));
  assert.ok(!feasible.nonAdjustableCases.some(c => c.caseCode === 'L2-FR-C09'));
  assert.ok(feasible.groups.some(g => g.groupKey === 'FR:T1+T3' && g.forecastHighUnits > 0));
  assert.ok(feasible.allocations.some(a => a.market === 'FR' && a.demandSku === 'T1' && a.shippedSku === 'T3' && a.substitution));
  assert.ok(feasible.routeBoard[0].caseCapacities.some(c => c.sku === 'T1' && c.maxWholeCasesByUnitLimit === 12));

  const late = runTrial(dataset, forecasts, { asOf, targetWeek: 6, shipWeek: 6, scenario: 'high' });
  assert.ok(late.lateOptions.some(o => o.lot === 'L2' && o.arrivalWeek === 7 && o.approvalRequired));
  const feasibleGap = feasible.gaps.reduce((s, g) => s + g.gapUnits, 0);
  const lateGap = late.gaps.reduce((s, g) => s + g.gapUnits, 0);
  assert.ok(lateGap > feasibleGap);
  assert.ok(late.approvalItems.some(x => x.includes('需人工批准')));
});

test('录入新周后可持久化、复检并指出版次纠正', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tea-plan-'));
  try {
    await initWorkspace(dir);
    const intake = JSON.parse(await readFile(path.join(packageRoot, 'examples/intake-week6.json'), 'utf8'));
    const result = await enterRecords(dir, intake);
    assert.ok(result.changes.length >= 10);

    let reloaded = await loadDataset(dir);
    let corrections = buildEntryCorrections(reloaded, { week: 6, asOf: 6 });
    assert.equal(corrections.corrections.some(c => c.type === 'version'), false);

    const badVersion = JSON.parse(await readFile(path.join(packageRoot, 'examples/correct-version-error.json'), 'utf8'));
    await enterRecords(dir, badVersion);
    reloaded = await loadDataset(dir);
    corrections = buildEntryCorrections(reloaded, { week: 6, asOf: 6 });
    const versionIssue = corrections.corrections.find(c => c.type === 'version' && c.order === 'W6DE1');
    assert.ok(versionIssue);
    assert.equal(versionIssue.enteredVersion, 'v1');
    assert.equal(versionIssue.expectedVersion, 'v2');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('促销错发退款进入预测核验，但不释放促销样品', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tea-promo-'));
  try {
    await initWorkspace(dir);
    const payload = JSON.parse(await readFile(path.join(packageRoot, 'examples/refund-promo-misship.json'), 'utf8'));
    await enterRecords(dir, payload);
    const reloaded = await loadDataset(dir);
    const checks = verifyPromoRefunds(reloaded, { asOf: 6 });
    const misship = checks.find(c => c.order === 'PROMO-MISS-1');
    assert.ok(misship);
    assert.equal(misship.reasonClass, 'promo_misship');
    assert.match(misship.promoSampleRelease, /只有 promos.state=cancelled/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI validate 可运行', () => {
  const result = spawnSync(process.execPath, [path.join(packageRoot, 'bin/tea-plan.mjs'), 'validate'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.valid, true);
});
