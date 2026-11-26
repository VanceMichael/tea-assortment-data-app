#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { initWorkspace, enterRecords, defaultDataDir } from '../src/io.mjs';
import { validateDataset } from '../src/validate.mjs';
import { loadDataset } from '../src/io.mjs';
import { buildDemandObservations, forecastAll } from '../src/demand.mjs';
import { resolveAsOf, runBacktest, buildEntryCorrections, verifyPromoRefunds } from '../src/review.mjs';
import { runTrial, buildPromoLocks } from '../src/allocate.mjs';
import { buildReport, renderMarkdown } from '../src/report.mjs';

function parseArgs(argv) {
  const [command = 'report', ...rest] = argv;
  const options = { _: [], command };
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (next === undefined || next.startsWith('--')) {
        options[key] = true;
      } else {
        options[key] = next;
        i += 1;
      }
    } else {
      options._.push(token);
    }
  }
  for (const key of ['as-of', 'target-week', 'ship-week', 'week', 'lookback']) {
    if (options[key] !== undefined && options[key] !== true) options[key] = Number(options[key]);
  }
  return options;
}

function dataDirOf(options) {
  return path.resolve(options.data ?? options.dir ?? process.env.TEA_DATA_DIR ?? defaultDataDir);
}

async function writeOutput(content, out) {
  if (!out) {
    process.stdout.write(content.endsWith('\n') ? content : `${content}\n`);
    return;
  }
  const file = path.resolve(out);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, 'utf8');
  console.error(`已写入 ${file}`);
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const command = options.command === '--help' || options.command === '-h' ? 'help' : options.command;

  if (command === 'help') {
    console.log(`tea-plan: 黑茶需求分析与整箱试配工具

命令:
  init [--dir workdata]
  enter --data workdata --file intake.json
  validate [--data fixtures]
  demand [--data DIR] [--target-week N] [--as-of N] [--format json|markdown]
  backtest [--data DIR] [--as-of N]
  review [--data DIR] [--week N] [--as-of N]
  promo-refunds [--data DIR] [--as-of N]
  trial [--data DIR] [--target-week N] [--as-of N] [--ship-week N] [--scenario low|high] [--include-proposed]
  cases [--data DIR] [--target-week N] [--as-of N] [--market DE|FR]
  report [--data DIR] [--format markdown|json] [--out FILE]

示例:
  npm run init:workdata
  node bin/tea-plan.mjs enter --data workdata --file examples/intake-week6.json
  npm run report
`);
    return;
  }

  if (command === 'init') {
    const target = await initWorkspace(options.dir ?? 'workdata', { force: options.force === true });
    console.log(`已初始化可录入工作副本：${target}`);
    console.log(`下一步：npm run plan -- enter --data "${target}" --file examples/intake-week6.json`);
    return;
  }

  if (command === 'enter') {
    const dataDir = dataDirOf(options);
    if (!options.file) throw new Error('enter 需要 --file intake.json');
    const payload = JSON.parse(await readFile(path.resolve(options.file), 'utf8'));
    const result = await enterRecords(dataDir, payload);
    printJson(result);
    return;
  }

  const dataDir = dataDirOf(options);
  const dataset = await loadDataset(dataDir);
  validateDataset(dataset);
  const asOf = options['as-of'] ?? resolveAsOf(dataset.tables);
  const latestWeek = Math.max(...dataset.tables.commerce.map(r => Number(r.week)));
  const targetWeek = options['target-week'] ?? latestWeek + 1;
  const shipWeek = options['ship-week'] ?? asOf;
  const lookback = options.lookback ?? null;

  if (command === 'validate') {
    printJson(validateDataset(dataset));
    return;
  }

  if (command === 'demand') {
    const obs = buildDemandObservations(dataset, { asOf });
    const forecasts = forecastAll(dataset, obs, { targetWeek, lookback });
    if (options.format === 'markdown' || options.format === 'md') {
      const report = await buildReport({ dataDir, asOf, targetWeek, shipWeek, lookback });
      await writeOutput(renderMarkdown(report), options.out);
    } else {
      printJson({ asOf, targetWeek, forecasts });
    }
    return;
  }

  if (command === 'backtest') {
    const result = runBacktest(dataset, { asOf, lookback });
    if (options.format === 'markdown') {
      // Full report contains the markdown backtest table.
      const report = await buildReport({ dataDir, asOf, targetWeek, shipWeek, lookback });
      await writeOutput(renderMarkdown(report), options.out);
    } else {
      printJson(result);
    }
    return;
  }

  if (command === 'review') {
    const week = options.week ?? latestWeek;
    printJson(buildEntryCorrections(dataset, { week, asOf, lookback }));
    return;
  }

  if (command === 'promo-refunds') {
    printJson(verifyPromoRefunds(dataset, { asOf }));
    return;
  }

  if (command === 'cases') {
    const obs = buildDemandObservations(dataset, { asOf });
    const forecasts = forecastAll(dataset, obs, { targetWeek, lookback });
    const trial = runTrial(dataset, forecasts, { asOf, targetWeek, shipWeek, scenario: options.scenario ?? 'high', includeProposed: options['include-proposed'] === true });
    const market = options.market;
    const cases = trial.cases.filter(c => !market || c.market === market);
    if (options.format === 'markdown') {
      const lines = [`# 第${targetWeek}周试配箱板（asOf ${asOf}）`, ''];
      for (const c of cases) lines.push(`- \`${c.caseCode}\` [${c.status}] ${c.market} ${c.sku}/${c.version} ${c.caseUnits}单位/箱；adjustable=${c.adjustable}${c.requiresManualApproval ? '；跨仓需人工批准' : ''}；${c.reason}`);
      await writeOutput(lines.join('\n'), options.out);
    } else {
      printJson({ nonAdjustable: trial.nonAdjustableCases, cases, approvalItems: trial.approvalItems });
    }
    return;
  }

  if (command === 'trial') {
    const obs = buildDemandObservations(dataset, { asOf });
    const forecasts = forecastAll(dataset, obs, { targetWeek, lookback });
    const scenario = options.scenario ?? 'high';
    const trial = runTrial(dataset, forecasts, { asOf, targetWeek, shipWeek, scenario, includeProposed: options['include-proposed'] === true });
    if (options.format === 'markdown' || options.format === 'md') {
      const report = await buildReport({ dataDir, asOf, targetWeek, shipWeek, lookback, scenario });
      await writeOutput(renderMarkdown(report), options.out);
    } else {
      printJson(trial);
    }
    return;
  }

  if (command === 'report') {
    const report = await buildReport({ dataDir, asOf, targetWeek, shipWeek, lookback, scenario: options.scenario ?? 'high' });
    const format = options.format ?? 'markdown';
    const output = format === 'json' ? JSON.stringify(report, null, 2) : renderMarkdown(report);
    await writeOutput(output, options.out);
    return;
  }

  throw new Error(`未知命令：${command}。可用：init|enter|validate|demand|backtest|review|promo-refunds|trial|cases|report|help`);
}

main().catch(error => {
  console.error(error.stack ? error.message : error);
  process.exitCode = 1;
});
