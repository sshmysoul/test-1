/**
 * 运行回测 - 仅使用 Polymarket 真实历史数据 (7天)
 */

import * as fs from 'fs';
import * as path from 'path';
import { PolymarketSDK } from '../../src/index.js';
import { BacktestEngine, formatResult, type MarketData } from './engine.js';
import { ALL_STRATEGIES, STRATEGY_CATALOG, type Strategy } from './strategies.js';

interface CliOptions {
  strategies: string[];
  dataFile?: string;
  showHelp?: boolean;
  invalidArg?: string;
}

function parseCliOptions(): CliOptions {
  const args = process.argv.slice(2);
  const options: CliOptions = { strategies: [] };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--strategy' || arg === '-s') {
      const value = args[i + 1];
      if (!value) {
        options.invalidArg = '--strategy';
        options.showHelp = true;
        break;
      }
      options.strategies.push(value.toLowerCase());
      i++;
    } else if (arg === '--data-file' || arg === '-f') {
      const value = args[i + 1];
      if (!value) {
        options.invalidArg = '--data-file';
        options.showHelp = true;
        break;
      }
      options.dataFile = value;
      i++;
    } else if (arg === '--help' || arg === '-h') {
      options.showHelp = true;
    } else {
      options.invalidArg = arg;
      options.showHelp = true;
      break;
    }
  }

  return options;
}

function printUsage() {
  console.log(`用法: npm run backtest -- [选项]

选项:
  -s, --strategy <name>    只运行指定策略 (可重复指定)
  -f, --data-file <path>   使用 collect-data 生成的本地 JSON
  -h, --help               查看帮助

可用策略别名:
  ${Array.from(new Set(Object.keys(STRATEGY_CATALOG))).join(', ')}
`);
}

async function loadDataFromFile(filePath: string): Promise<MarketData[]> {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`数据文件不存在: ${resolved}`);
  }

  const raw = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
  if (!Array.isArray(raw)) {
    throw new Error('数据文件格式错误，需为数组');
  }

  const normalized: MarketData[] = raw
    .map((point, idx) => {
      if (typeof point.timestamp !== 'number' || typeof point.marketEndTime !== 'number') {
        throw new Error(`第 ${idx + 1} 条缺少 timestamp/marketEndTime`);
      }
      return {
        timestamp: Number(point.timestamp),
        upAsk: Number(point.upAsk),
        upBid: Number(point.upBid ?? point.upAsk),
        upAskSize: Number(point.upAskSize ?? 0),
        downAsk: Number(point.downAsk),
        downBid: Number(point.downBid ?? point.downAsk),
        downAskSize: Number(point.downAskSize ?? 0),
        binancePrice: point.binancePrice !== undefined ? Number(point.binancePrice) : undefined,
        marketEndTime: Number(point.marketEndTime),
        marketSlug: point.marketSlug,
      } satisfies MarketData;
    })
    .filter(d =>
      Number.isFinite(d.upAsk) &&
      Number.isFinite(d.downAsk) &&
      d.upAsk > 0 &&
      d.downAsk > 0
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  console.log(`\n[本地数据] 已加载 ${normalized.length} 条记录 (${resolved})`);
  return normalized;
}

function resolveStrategies(keys: string[]): Strategy[] {
  if (keys.length === 0) {
    return ALL_STRATEGIES;
  }

  const resolved: Strategy[] = [];
  const seen = new Set<Strategy>();
  for (const raw of keys) {
    const key = raw.toLowerCase();
    const strategy = STRATEGY_CATALOG[key];
    if (!strategy) {
      console.log(`未知策略: ${raw}`);
      printUsage();
      process.exit(1);
    }
    if (!seen.has(strategy)) {
      resolved.push(strategy);
      seen.add(strategy);
    }
  }
  return resolved;
}

type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';
const COINS: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];

/**
 * 生成历史市场的 slug 列表
 * 格式: btc-updown-15m-{timestamp}
 */
function generateHistoricalSlugs(coin: Coin, daysBack: number): string[] {
  const slugs: string[] = [];
  const now = Math.floor(Date.now() / 1000);
  const interval = 15 * 60; // 15 分钟 = 900 秒

  // 从当前时间往回推 daysBack 天
  const startTime = now - daysBack * 24 * 60 * 60;

  // 对齐到 15 分钟边界
  const alignedStart = Math.floor(startTime / interval) * interval;
  const alignedNow = Math.floor(now / interval) * interval;

  for (let ts = alignedStart; ts <= alignedNow; ts += interval) {
    slugs.push(`${coin.toLowerCase()}-updown-15m-${ts}`);
  }

  return slugs;
}

async function fetchHistoricalMarketData(
  sdk: PolymarketSDK,
  coin: Coin,
  daysBack: number = 7
): Promise<MarketData[]> {
  console.log(`\n获取 ${coin} 近 ${daysBack} 天历史数据...`);

  const data: MarketData[] = [];
  const slugs = generateHistoricalSlugs(coin, daysBack);
  console.log(`  生成 ${slugs.length} 个市场 slug`);

  // 批量获取市场数据
  const BATCH_SIZE = 20;
  let marketsFound = 0;
  let tradesFound = 0;

  for (let i = 0; i < slugs.length; i += BATCH_SIZE) {
    const batch = slugs.slice(i, i + BATCH_SIZE);

    // 并行获取每个市场
    const results = await Promise.all(
      batch.map(async (slug) => {
        try {
          // 从 slug 解析结束时间
          const parts = slug.split('-');
          const startTs = parseInt(parts[parts.length - 1]) * 1000;
          const endTs = startTs + 15 * 60 * 1000;

          // 获取市场信息
          const markets = await sdk.gammaApi.getMarkets({ slug, limit: 1 });
          if (markets.length === 0) return null;

          const market = markets[0];
          marketsFound++;

          // 获取交易数据
          const trades = await sdk.dataApi.getTradesByMarket(market.conditionId, 1000);
          if (trades.length === 0) return null;

          tradesFound += trades.length;

          // 按分钟分组交易
          const grouped = new Map<number, { up: any[]; down: any[] }>();

          for (const trade of trades) {
            const minute = Math.floor(trade.timestamp / 60000) * 60000;
            if (!grouped.has(minute)) {
              grouped.set(minute, { up: [], down: [] });
            }

            const group = grouped.get(minute)!;
            // 判断是 UP 还是 DOWN
            const outcomeStr = String(trade.outcome || '').toLowerCase();
            const isUp = outcomeStr === 'yes' || outcomeStr === 'up' ||
                         outcomeStr.includes('up') || outcomeStr.includes('yes');

            if (isUp) {
              group.up.push(trade);
            } else {
              group.down.push(trade);
            }
          }

          // 转换为 MarketData
          const marketData: MarketData[] = [];
          for (const [timestamp, group] of grouped) {
            const avgUp = group.up.length > 0
              ? group.up.reduce((sum, t) => sum + parseFloat(t.price || '0'), 0) / group.up.length
              : 0;
            const avgDown = group.down.length > 0
              ? group.down.reduce((sum, t) => sum + parseFloat(t.price || '0'), 0) / group.down.length
              : 0;

            // Bug fix #3: Skip data points with missing prices (don't default to 0.5)
            // Only include if BOTH UP and DOWN have valid prices
            if (avgUp > 0.01 && avgDown > 0.01) {
              // Bug fix #2: Use realistic spread of 3-5% instead of 1%
              const spread = 0.04; // 4% spread (realistic for 15m markets)
              marketData.push({
                timestamp,
                upAsk: Math.min(avgUp * (1 + spread / 2), 0.99),
                upBid: Math.max(avgUp * (1 - spread / 2), 0.01),
                upAskSize: group.up.reduce((sum, t) => sum + parseFloat(t.size || '0'), 0) || 0,
                downAsk: Math.min(avgDown * (1 + spread / 2), 0.99),
                downBid: Math.max(avgDown * (1 - spread / 2), 0.01),
                downAskSize: group.down.reduce((sum, t) => sum + parseFloat(t.size || '0'), 0) || 0,
                marketEndTime: endTs,
                marketSlug: slug,
              });
            }
          }

          return marketData;
        } catch (e) {
          return null;
        }
      })
    );

    // 收集结果
    for (const result of results) {
      if (result) {
        data.push(...result);
      }
    }

    // 进度显示
    const progress = Math.min(100, Math.round((i + BATCH_SIZE) / slugs.length * 100));
    process.stdout.write(`\r  进度: ${progress}% | 市场: ${marketsFound} | 交易: ${tradesFound}`);

    // 避免 rate limit
    await new Promise(r => setTimeout(r, 100));
  }

  console.log(`\n  ${coin}: ${marketsFound} 个市场, ${data.length} 条数据点`);
  return data;
}

async function main() {
  const options = parseCliOptions();
  if (options.showHelp) {
    if (options.invalidArg) {
      console.log(`参数错误: ${options.invalidArg}`);
    }
    printUsage();
    if (options.invalidArg) process.exit(1);
    return;
  }

  const selectedStrategies = resolveStrategies(options.strategies);
  const DAYS_BACK = 7;
  const INITIAL_CAPITAL = 1000;

  console.log('╔════════════════════════════════════════════════════════════╗');
  console.log(`║   Polymarket 15M 套利策略回测 (真实手续费+滑点+成交率)       ║`);
  console.log('╚════════════════════════════════════════════════════════════╝');
  console.log(`\n初始资金: $${INITIAL_CAPITAL}`);
  console.log(`回测周期: ${options.dataFile ? '本地数据集' : `${DAYS_BACK} 天`}`);
  console.log(`手续费: Polymarket 动态费率 (最高3%在价格50%时)`);
  console.log(`滑点: 0.5%`);
  console.log(`成交率: 70% (保守估计)`);
  console.log(`策略: ${selectedStrategies.map(s => s.name).join(', ')}`);

  const engine = new BacktestEngine({
    initialCapital: INITIAL_CAPITAL,
    feeRate: 0.001,        // 备用
    slippage: 0.005,       // 0.5% 滑点
    maxPositionSize: 50,   // 限制单次仓位
    fillRate: 0.7,         // 70% 成交率
    useDynamicFee: true,   // 使用 Polymarket 真实费率
  });

  let allData: MarketData[] = [];
  if (options.dataFile) {
    allData = await loadDataFromFile(options.dataFile);
  } else {
    console.log('\n[远程] 拉取 Polymarket 历史数据...');
    const sdk = new PolymarketSDK();
    for (const coin of COINS) {
      try {
        const coinData = await fetchHistoricalMarketData(sdk, coin, DAYS_BACK);
        allData.push(...coinData);
      } catch (e) {
        console.log(`  ${coin}: 获取失败 - ${e}`);
      }
    }
  }

  if (allData.length < 50) {
    console.log(`\n❌ 数据不足 (${allData.length} 条)，无法进行有效回测`);
    process.exit(1);
  }

  // 按时间排序
  allData.sort((a, b) => a.timestamp - b.timestamp);

  // 数据统计
  const timeRange = allData.length > 0
    ? `${new Date(allData[0].timestamp).toLocaleDateString()} ~ ${new Date(allData[allData.length - 1].timestamp).toLocaleDateString()}`
    : 'N/A';

  console.log(`\n════════════════════════════════════════`);
  console.log(`数据统计:`);
  console.log(`  总数据点: ${allData.length}`);
  console.log(`  时间范围: ${timeRange}`);
  console.log(`  数据来源: ${options.dataFile ? '本地文件' : 'Polymarket API'}`);
  console.log(`════════════════════════════════════════`);

  console.log('\n开始回测...\n');

  // 运行策略
  const results = [];
  for (const strategy of selectedStrategies) {
    const result = engine.run(strategy, allData);
    results.push(result);
    console.log(formatResult(result));
  }

  // 结果合理性检查
  console.log('\n╔════════════════════════════════════════════════════════════╗');
  console.log('║                    结果合理性检查                           ║');
  console.log('╚════════════════════════════════════════════════════════════╝\n');

  const dataPoints = allData.length;
  const estimatedDays = dataPoints / (24 * 60); // 假设每分钟一个数据点
  const MAX_DAILY_RETURN = 0.15; // 单日最大合理收益 15%
  const MAX_WIN_RATE = 0.85; // 胜率超过 85% 需要警告
  const MIN_TRADES_FOR_STATISTICAL_SIGNIFICANCE = 30;

  let hasWarnings = false;

  for (const r of results) {
    const warnings: string[] = [];

    // 检查日均收益是否过高
    const totalReturn = r.totalPnL / INITIAL_CAPITAL;
    const dailyReturn = totalReturn / Math.max(estimatedDays, 1);
    if (dailyReturn > MAX_DAILY_RETURN) {
      warnings.push(`日均收益 ${(dailyReturn * 100).toFixed(1)}% 超过 ${MAX_DAILY_RETURN * 100}% 阈值`);
    }

    // 检查胜率是否过高
    if (r.winRate > MAX_WIN_RATE && r.totalTrades >= 10) {
      warnings.push(`胜率 ${(r.winRate * 100).toFixed(1)}% 超过 ${MAX_WIN_RATE * 100}%，可能存在过拟合`);
    }

    // 检查交易数量是否足够
    if (r.totalTrades < MIN_TRADES_FOR_STATISTICAL_SIGNIFICANCE && r.totalPnL > 0) {
      warnings.push(`交易数 ${r.totalTrades} 不足 ${MIN_TRADES_FOR_STATISTICAL_SIGNIFICANCE}，统计显著性不足`);
    }

    // 检查 Sharpe Ratio 是否过高
    if (r.sharpeRatio > 5 && r.totalTrades >= 10) {
      warnings.push(`Sharpe Ratio ${r.sharpeRatio.toFixed(2)} 异常高，可能存在数据问题`);
    }

    // 检查手续费占比是否过低
    const feeRatio = r.totalFeesPaid / Math.max(r.totalPnL + r.totalFeesPaid, 1);
    if (feeRatio < 0.05 && r.totalTrades >= 10) {
      warnings.push(`手续费占比 ${(feeRatio * 100).toFixed(1)}% 偏低，可能低估了交易成本`);
    }

    if (warnings.length > 0) {
      hasWarnings = true;
      console.log(`⚠️  ${r.strategyName}:`);
      warnings.forEach(w => console.log(`   - ${w}`));
    }
  }

  if (!hasWarnings) {
    console.log('✅ 所有策略结果在合理范围内');
  }

  // 排名
  console.log('\n╔════════════════════════════════════════════════════════════╗');
  console.log('║                    策略排名 (按总收益)                      ║');
  console.log('╚════════════════════════════════════════════════════════════╝');

  results.sort((a, b) => b.totalPnL - a.totalPnL);

  console.log('\n排名 │ 策略名称              │ 总收益    │ 胜率   │ 交易数 │ Sharpe');
  console.log('─────┼───────────────────────┼───────────┼────────┼────────┼────────');

  results.forEach((r, i) => {
    const rank = i + 1;
    const name = r.strategyName.padEnd(20);
    const pnl = (r.totalPnL >= 0 ? '+' : '') + r.totalPnL.toFixed(2);
    const winRate = (r.winRate * 100).toFixed(1) + '%';
    const sharpe = r.sharpeRatio.toFixed(2);

    const color = r.totalPnL > 0 ? '\x1b[32m' : r.totalPnL < 0 ? '\x1b[31m' : '\x1b[0m';
    const reset = '\x1b[0m';

    console.log(
      `  ${rank}  │ ${name} │ ${color}${pnl.padStart(9)}${reset} │ ${winRate.padStart(6)} │ ${String(r.totalTrades).padStart(6)} │ ${sharpe.padStart(6)}`
    );
  });

  // 稳定性分析
  console.log('\n╔════════════════════════════════════════════════════════════╗');
  console.log('║                    稳定性分析                               ║');
  console.log('╚════════════════════════════════════════════════════════════╝');

  const profitable = results.filter(r => r.totalPnL > 0);
  const stable = results.filter(r =>
    r.totalPnL > 0 && r.winRate > 0.5 && r.maxDrawdown < 0.1 && r.totalTrades >= 5
  );

  if (stable.length > 0) {
    console.log('\n✅ 稳定盈利策略 (盈利 + 胜率>50% + 回撤<10% + 交易>=5):');
    stable.forEach(s => {
      console.log(`   - ${s.strategyName}`);
      console.log(`     收益: $${s.totalPnL.toFixed(2)} (${((s.totalPnL / 1000) * 100).toFixed(2)}%)`);
      console.log(`     胜率: ${(s.winRate * 100).toFixed(1)}% | 交易: ${s.totalTrades} | 回撤: ${(s.maxDrawdown * 100).toFixed(2)}%`);
    });
  } else if (profitable.length > 0) {
    console.log('\n⚠️ 有盈利但不够稳定的策略:');
    profitable.forEach(s => {
      console.log(`   - ${s.strategyName}: $${s.totalPnL.toFixed(2)}, 胜率 ${(s.winRate * 100).toFixed(1)}%`);
    });
  } else {
    console.log('\n❌ 当前数据下所有策略均未盈利');
  }

  // 最佳策略详情
  const best = results[0];
  if (best && best.totalTrades > 0) {
    console.log('\n╔════════════════════════════════════════════════════════════╗');
    console.log(`║  最佳策略详情: ${best.strategyName.padEnd(42)}║`);
    console.log('╚════════════════════════════════════════════════════════════╝');

    console.log(`\n最近 10 笔交易:`);
    const recentTrades = best.trades.slice(-10);
    recentTrades.forEach(t => {
      const time = new Date(t.timestamp).toLocaleString();
      const pnlStr = t.pnl !== undefined
        ? (t.pnl >= 0 ? '\x1b[32m+' : '\x1b[31m') + t.pnl.toFixed(2) + '\x1b[0m'
        : '';
      console.log(`  [${time}] ${t.action.padEnd(10)} ${t.size.toFixed(1)}@${t.price.toFixed(3)} ${pnlStr}`);
    });
  }

  console.log('\n回测完成 (仅使用 Polymarket 真实数据)');
}

main().catch(console.error);
