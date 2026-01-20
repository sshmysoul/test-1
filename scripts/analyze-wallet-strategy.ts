/**
 * Wallet Strategy Analysis Script
 *
 * Analyzes trading strategy for a specific Polymarket wallet address
 * Target: 0x6031b6eed1c97e853c6e0f03ad3ce3529351f96d
 *
 * Run: npx tsx scripts/analyze-wallet-strategy.ts
 */

import { PolymarketSDK, type Position, type Activity, type ClosedPosition } from '../src/index.js';

const TARGET_ADDRESS = '0x6031b6eed1c97e853c6e0f03ad3ce3529351f96d';

interface MarketAnalysis {
  conditionId: string;
  title: string;
  outcome: string;
  trades: Activity[];
  totalBuy: number;
  totalSell: number;
  avgBuyPrice: number;
  avgSellPrice: number;
  profitEstimate: number;
  holdingPeriodDays: number;
}

interface TradingPattern {
  totalTrades: number;
  buyCount: number;
  sellCount: number;
  avgTradeSize: number;
  maxTradeSize: number;
  minTradeSize: number;
  tradingFrequencyPerDay: number;
  preferredTimeOfDay: string;
  avgHoldingPeriodDays: number;
}

interface MarketPreference {
  category: string;
  count: number;
  volume: number;
  avgPnl: number;
}

interface StrategyReport {
  address: string;
  profile: {
    totalPnL: number;
    realizedPnL: number;
    unrealizedPnL: number;
    positionCount: number;
    winRate: number;
  };
  tradingPattern: TradingPattern;
  marketPreferences: MarketPreference[];
  topWinningTrades: MarketAnalysis[];
  topLosingTrades: MarketAnalysis[];
  strategyCharacteristics: string[];
}

// Category detection based on market title keywords
function detectCategory(title: string): string {
  const lower = title.toLowerCase();

  if (lower.includes('trump') || lower.includes('biden') || lower.includes('president') ||
      lower.includes('election') || lower.includes('congress') || lower.includes('democrat') ||
      lower.includes('republican') || lower.includes('senate') || lower.includes('governor')) {
    return 'Politics';
  }
  if (lower.includes('bitcoin') || lower.includes('btc') || lower.includes('ethereum') ||
      lower.includes('eth') || lower.includes('crypto') || lower.includes('sol') ||
      lower.includes('xrp') || lower.includes('price')) {
    return 'Crypto';
  }
  if (lower.includes('nfl') || lower.includes('nba') || lower.includes('sports') ||
      lower.includes('game') || lower.includes('match') || lower.includes('championship') ||
      lower.includes('super bowl') || lower.includes('playoffs')) {
    return 'Sports';
  }
  if (lower.includes('fed') || lower.includes('rate') || lower.includes('gdp') ||
      lower.includes('inflation') || lower.includes('unemployment') || lower.includes('economy')) {
    return 'Economics';
  }
  if (lower.includes('ai') || lower.includes('tech') || lower.includes('apple') ||
      lower.includes('google') || lower.includes('meta') || lower.includes('tesla')) {
    return 'Tech';
  }
  if (lower.includes('weather') || lower.includes('temperature') || lower.includes('hurricane')) {
    return 'Weather';
  }

  return 'Other';
}

// Determine time of day from timestamp
function getTimeOfDay(timestamp: number): string {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 6 && hour < 12) return 'Morning (6-12 UTC)';
  if (hour >= 12 && hour < 18) return 'Afternoon (12-18 UTC)';
  if (hour >= 18 && hour < 24) return 'Evening (18-24 UTC)';
  return 'Night (0-6 UTC)';
}

// Group activities by market
function groupByMarket(activities: Activity[]): Map<string, Activity[]> {
  const grouped = new Map<string, Activity[]>();
  for (const activity of activities) {
    const key = activity.conditionId;
    if (!grouped.has(key)) {
      grouped.set(key, []);
    }
    grouped.get(key)!.push(activity);
  }
  return grouped;
}

// Analyze market trading
function analyzeMarketTrading(activities: Activity[]): MarketAnalysis | null {
  if (activities.length === 0) return null;

  const buys = activities.filter(a => a.side === 'BUY');
  const sells = activities.filter(a => a.side === 'SELL');

  const totalBuy = buys.reduce((sum, a) => sum + (a.usdcSize || a.size * a.price), 0);
  const totalSell = sells.reduce((sum, a) => sum + (a.usdcSize || a.size * a.price), 0);

  const buyShares = buys.reduce((sum, a) => sum + a.size, 0);
  const sellShares = sells.reduce((sum, a) => sum + a.size, 0);

  const avgBuyPrice = buyShares > 0 ? totalBuy / buyShares : 0;
  const avgSellPrice = sellShares > 0 ? totalSell / sellShares : 0;

  // Calculate holding period
  const timestamps = activities.map(a => a.timestamp);
  const firstTrade = Math.min(...timestamps);
  const lastTrade = Math.max(...timestamps);
  const holdingPeriodDays = (lastTrade - firstTrade) / (1000 * 60 * 60 * 24);

  // Estimate profit (simplified - assumes all sells are closing positions)
  const profitEstimate = totalSell - totalBuy;

  return {
    conditionId: activities[0].conditionId,
    title: activities[0].title || 'Unknown Market',
    outcome: activities[0].outcome,
    trades: activities,
    totalBuy,
    totalSell,
    avgBuyPrice,
    avgSellPrice,
    profitEstimate,
    holdingPeriodDays,
  };
}

async function main() {
  console.log('='.repeat(80));
  console.log('POLYMARKET WALLET STRATEGY ANALYSIS');
  console.log('='.repeat(80));
  console.log(`\nTarget Address: ${TARGET_ADDRESS}`);
  console.log(`Analysis Date: ${new Date().toISOString()}\n`);

  const sdk = new PolymarketSDK();

  // ===== 1. Basic Profile =====
  console.log('\n' + '='.repeat(60));
  console.log('1. WALLET PROFILE');
  console.log('='.repeat(60));

  try {
    const profile = await sdk.wallets.getWalletProfile(TARGET_ADDRESS);
    console.log(`\n   Total PnL:        $${profile.totalPnL.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
    console.log(`   Realized PnL:     $${profile.realizedPnL.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
    console.log(`   Unrealized PnL:   $${profile.unrealizedPnL.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
    console.log(`   Positions:        ${profile.positionCount}`);
    console.log(`   Trade Count:      ${profile.tradeCount}`);
    console.log(`   Smart Score:      ${profile.smartScore}/100`);
    console.log(`   Last Active:      ${profile.lastActiveAt.toISOString()}`);
  } catch (error) {
    console.log(`   Error getting profile: ${(error as Error).message}`);
  }

  // ===== 2. Current Positions =====
  console.log('\n' + '='.repeat(60));
  console.log('2. CURRENT POSITIONS');
  console.log('='.repeat(60));

  let positions: Position[] = [];
  try {
    positions = await sdk.dataApi.getPositions(TARGET_ADDRESS);
    console.log(`\n   Found ${positions.length} active positions:\n`);

    // Sort by current value
    const sortedPositions = positions
      .map(p => ({
        ...p,
        currentValue: p.currentValue || p.size * (p.curPrice || p.avgPrice),
      }))
      .sort((a, b) => b.currentValue - a.currentValue);

    let totalValue = 0;
    let totalPnl = 0;
    let winningPositions = 0;

    for (const pos of sortedPositions.slice(0, 15)) {
      const value = pos.currentValue || 0;
      const pnl = pos.cashPnl || 0;
      totalValue += value;
      totalPnl += pnl;
      if (pnl > 0) winningPositions++;

      const category = detectCategory(pos.title);
      const pnlStr = pnl >= 0 ? `+$${pnl.toFixed(2)}` : `-$${Math.abs(pnl).toFixed(2)}`;
      const pnlPercent = pos.percentPnl ? `(${pos.percentPnl.toFixed(1)}%)` : '';

      console.log(`   [${category.padEnd(10)}] ${pos.title.slice(0, 45).padEnd(45)}`);
      console.log(`              Outcome: ${pos.outcome.padEnd(10)} | Size: ${pos.size.toFixed(2).padStart(10)} | Value: $${value.toFixed(2).padStart(10)} | PnL: ${pnlStr.padStart(12)} ${pnlPercent}`);
    }

    if (positions.length > 15) {
      console.log(`\n   ... and ${positions.length - 15} more positions`);
    }

    console.log('\n   --- Position Summary ---');
    console.log(`   Total Portfolio Value: $${totalValue.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
    console.log(`   Total Unrealized PnL:  $${totalPnl.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
    console.log(`   Win Rate (current):    ${((winningPositions / positions.length) * 100).toFixed(1)}%`);

  } catch (error) {
    console.log(`   Error getting positions: ${(error as Error).message}`);
  }

  // ===== 3. Closed Positions (Historical Performance) =====
  console.log('\n' + '='.repeat(60));
  console.log('3. CLOSED POSITIONS (HISTORICAL)');
  console.log('='.repeat(60));

  let closedPositions: ClosedPosition[] = [];
  try {
    closedPositions = await sdk.dataApi.getClosedPositions(TARGET_ADDRESS, {
      limit: 50,
      sortBy: 'REALIZEDPNL',
      sortDirection: 'DESC',
    });

    console.log(`\n   Found ${closedPositions.length} closed positions:\n`);

    let totalRealizedPnl = 0;
    let closedWins = 0;

    console.log('   Top Winners:');
    for (const pos of closedPositions.slice(0, 5)) {
      totalRealizedPnl += pos.realizedPnl;
      if (pos.realizedPnl > 0) closedWins++;

      const pnlStr = pos.realizedPnl >= 0 ? `+$${pos.realizedPnl.toFixed(2)}` : `-$${Math.abs(pos.realizedPnl).toFixed(2)}`;
      console.log(`     ${pnlStr.padStart(12)} | ${pos.title.slice(0, 50)}`);
    }

    // Get losers
    const losers = closedPositions.filter(p => p.realizedPnl < 0).sort((a, b) => a.realizedPnl - b.realizedPnl);
    if (losers.length > 0) {
      console.log('\n   Top Losers:');
      for (const pos of losers.slice(0, 5)) {
        const pnlStr = `-$${Math.abs(pos.realizedPnl).toFixed(2)}`;
        console.log(`     ${pnlStr.padStart(12)} | ${pos.title.slice(0, 50)}`);
      }
    }

    // Calculate stats
    const winners = closedPositions.filter(p => p.realizedPnl > 0);
    const avgWin = winners.length > 0 ? winners.reduce((s, p) => s + p.realizedPnl, 0) / winners.length : 0;
    const avgLoss = losers.length > 0 ? losers.reduce((s, p) => s + p.realizedPnl, 0) / losers.length : 0;

    console.log('\n   --- Closed Position Stats ---');
    console.log(`   Total Realized PnL: $${totalRealizedPnl.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
    console.log(`   Win Rate:           ${((winners.length / closedPositions.length) * 100).toFixed(1)}%`);
    console.log(`   Average Win:        $${avgWin.toFixed(2)}`);
    console.log(`   Average Loss:       $${avgLoss.toFixed(2)}`);
    console.log(`   Profit Factor:      ${avgLoss !== 0 ? Math.abs(avgWin / avgLoss).toFixed(2) : 'N/A'}`);

  } catch (error) {
    console.log(`   Error getting closed positions: ${(error as Error).message}`);
  }

  // ===== 4. Trading Activity Analysis =====
  console.log('\n' + '='.repeat(60));
  console.log('4. TRADING ACTIVITY ANALYSIS');
  console.log('='.repeat(60));

  let activities: Activity[] = [];
  try {
    // Get all activities
    const activitySummary = await sdk.wallets.getWalletActivity(TARGET_ADDRESS, {
      fetchAll: true,
      maxItems: 5000,
    });
    activities = activitySummary.activities.filter(a => a.type === 'TRADE');

    console.log(`\n   Total Activities: ${activitySummary.activities.length}`);
    console.log(`   Trade Activities: ${activities.length}`);

    if (activitySummary.timeRange) {
      console.log(`   Time Range: ${activitySummary.timeRange.earliest.toISOString()} to ${activitySummary.timeRange.latest.toISOString()}`);

      const daySpan = (activitySummary.timeRange.latest.getTime() - activitySummary.timeRange.earliest.getTime()) / (1000 * 60 * 60 * 24);
      console.log(`   Active Period: ${daySpan.toFixed(1)} days`);
    }

    // Analyze trading patterns
    const buys = activities.filter(a => a.side === 'BUY');
    const sells = activities.filter(a => a.side === 'SELL');

    console.log(`\n   Buy Orders:  ${buys.length}`);
    console.log(`   Sell Orders: ${sells.length}`);
    console.log(`   Buy/Sell Ratio: ${sells.length > 0 ? (buys.length / sells.length).toFixed(2) : 'N/A'}`);

    // Volume analysis
    const totalBuyVolume = buys.reduce((s, a) => s + (a.usdcSize || a.size * a.price), 0);
    const totalSellVolume = sells.reduce((s, a) => s + (a.usdcSize || a.size * a.price), 0);
    const tradeSizes = activities.map(a => a.usdcSize || a.size * a.price).filter(s => s > 0);

    console.log(`\n   Total Buy Volume:  $${totalBuyVolume.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
    console.log(`   Total Sell Volume: $${totalSellVolume.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
    console.log(`   Net Flow:          $${(totalBuyVolume - totalSellVolume).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);

    if (tradeSizes.length > 0) {
      const avgSize = tradeSizes.reduce((s, v) => s + v, 0) / tradeSizes.length;
      const maxSize = Math.max(...tradeSizes);
      const minSize = Math.min(...tradeSizes);
      const medianSize = tradeSizes.sort((a, b) => a - b)[Math.floor(tradeSizes.length / 2)];

      console.log(`\n   --- Trade Size Analysis ---`);
      console.log(`   Average Trade Size: $${avgSize.toFixed(2)}`);
      console.log(`   Median Trade Size:  $${medianSize.toFixed(2)}`);
      console.log(`   Max Trade Size:     $${maxSize.toFixed(2)}`);
      console.log(`   Min Trade Size:     $${minSize.toFixed(2)}`);
    }

    // Time of day analysis
    const timeDistribution = new Map<string, number>();
    for (const activity of activities) {
      const timeOfDay = getTimeOfDay(activity.timestamp);
      timeDistribution.set(timeOfDay, (timeDistribution.get(timeOfDay) || 0) + 1);
    }

    console.log(`\n   --- Trading Time Distribution ---`);
    for (const [time, count] of [...timeDistribution.entries()].sort((a, b) => b[1] - a[1])) {
      const percent = ((count / activities.length) * 100).toFixed(1);
      console.log(`   ${time}: ${count} trades (${percent}%)`);
    }

  } catch (error) {
    console.log(`   Error getting activities: ${(error as Error).message}`);
  }

  // ===== 5. Market Preference Analysis =====
  console.log('\n' + '='.repeat(60));
  console.log('5. MARKET PREFERENCE ANALYSIS');
  console.log('='.repeat(60));

  if (activities.length > 0) {
    // Category analysis
    const categoryStats = new Map<string, { count: number; volume: number; markets: Set<string> }>();

    for (const activity of activities) {
      const category = detectCategory(activity.title || '');
      if (!categoryStats.has(category)) {
        categoryStats.set(category, { count: 0, volume: 0, markets: new Set() });
      }
      const stats = categoryStats.get(category)!;
      stats.count++;
      stats.volume += activity.usdcSize || activity.size * activity.price;
      stats.markets.add(activity.conditionId);
    }

    console.log('\n   --- Trading by Category ---');
    const sortedCategories = [...categoryStats.entries()]
      .sort((a, b) => b[1].volume - a[1].volume);

    for (const [category, stats] of sortedCategories) {
      const percent = ((stats.count / activities.length) * 100).toFixed(1);
      console.log(`\n   ${category}:`);
      console.log(`     Trades: ${stats.count} (${percent}%)`);
      console.log(`     Volume: $${stats.volume.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
      console.log(`     Unique Markets: ${stats.markets.size}`);
    }

    // Most traded markets
    const marketGroups = groupByMarket(activities);
    const marketAnalyses: MarketAnalysis[] = [];

    for (const [, marketActivities] of marketGroups) {
      const analysis = analyzeMarketTrading(marketActivities);
      if (analysis) {
        marketAnalyses.push(analysis);
      }
    }

    console.log('\n   --- Most Actively Traded Markets ---');
    const topByVolume = marketAnalyses
      .map(m => ({ ...m, totalVolume: m.totalBuy + m.totalSell }))
      .sort((a, b) => b.totalVolume - a.totalVolume)
      .slice(0, 10);

    for (const market of topByVolume) {
      const netPnl = market.profitEstimate;
      const pnlStr = netPnl >= 0 ? `+$${netPnl.toFixed(2)}` : `-$${Math.abs(netPnl).toFixed(2)}`;
      console.log(`\n   ${market.title.slice(0, 50)}`);
      console.log(`     Total Volume: $${market.totalVolume.toFixed(2)} | Buy: $${market.totalBuy.toFixed(2)} | Sell: $${market.totalSell.toFixed(2)}`);
      console.log(`     Trades: ${market.trades.length} | Holding Period: ${market.holdingPeriodDays.toFixed(1)} days | Est. PnL: ${pnlStr}`);
    }
  }

  // ===== 6. Leaderboard Ranking =====
  console.log('\n' + '='.repeat(60));
  console.log('6. LEADERBOARD RANKING');
  console.log('='.repeat(60));

  try {
    const periods: Array<'day' | 'week' | 'month' | 'all'> = ['day', 'week', 'month', 'all'];

    for (const period of periods) {
      const ranking = await sdk.wallets.getUserPeriodPnl(TARGET_ADDRESS, period);
      if (ranking) {
        console.log(`\n   ${period.toUpperCase()} Period:`);
        console.log(`     Rank: #${ranking.rank}`);
        console.log(`     PnL: $${ranking.pnl.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
        console.log(`     Volume: $${ranking.volume.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
        console.log(`     Trades: ${ranking.tradeCount}`);
      } else {
        console.log(`\n   ${period.toUpperCase()} Period: Not ranked`);
      }
    }
  } catch (error) {
    console.log(`   Error getting leaderboard: ${(error as Error).message}`);
  }

  // ===== 7. Strategy Characteristics =====
  console.log('\n' + '='.repeat(60));
  console.log('7. STRATEGY CHARACTERISTICS');
  console.log('='.repeat(60));

  const characteristics: string[] = [];

  // Analyze based on collected data
  if (activities.length > 0) {
    const buys = activities.filter(a => a.side === 'BUY');
    const sells = activities.filter(a => a.side === 'SELL');

    // Trading style
    if (buys.length > sells.length * 1.5) {
      characteristics.push('Long-biased: Prefers buying and holding positions');
    } else if (sells.length > buys.length * 1.5) {
      characteristics.push('Active trader: Frequently closes positions');
    } else {
      characteristics.push('Balanced: Mix of buying and selling');
    }

    // Trade size analysis
    const tradeSizes = activities.map(a => a.usdcSize || a.size * a.price).filter(s => s > 0);
    if (tradeSizes.length > 0) {
      const avgSize = tradeSizes.reduce((s, v) => s + v, 0) / tradeSizes.length;
      if (avgSize > 500) {
        characteristics.push('High-volume trader: Average trade size > $500');
      } else if (avgSize > 100) {
        characteristics.push('Medium-volume trader: Average trade size $100-$500');
      } else {
        characteristics.push('Small-position trader: Average trade size < $100');
      }
    }

    // Market diversity
    const uniqueMarkets = new Set(activities.map(a => a.conditionId)).size;
    if (uniqueMarkets > 50) {
      characteristics.push('Diversified: Trades across many markets (50+)');
    } else if (uniqueMarkets > 20) {
      characteristics.push('Moderately diversified: Trades in 20-50 markets');
    } else {
      characteristics.push('Concentrated: Focuses on fewer than 20 markets');
    }

    // Category preference
    const categoryStats = new Map<string, number>();
    for (const activity of activities) {
      const category = detectCategory(activity.title || '');
      categoryStats.set(category, (categoryStats.get(category) || 0) + 1);
    }

    const topCategory = [...categoryStats.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topCategory && topCategory[1] > activities.length * 0.5) {
      characteristics.push(`Specialist: Over 50% trades in ${topCategory[0]} markets`);
    } else {
      characteristics.push('Generalist: Trades across multiple categories');
    }

    // Trading frequency
    if (activities.length > 0) {
      const timestamps = activities.map(a => a.timestamp);
      const firstTrade = Math.min(...timestamps);
      const lastTrade = Math.max(...timestamps);
      const daySpan = (lastTrade - firstTrade) / (1000 * 60 * 60 * 24);
      const tradesPerDay = activities.length / Math.max(daySpan, 1);

      if (tradesPerDay > 10) {
        characteristics.push('High-frequency: 10+ trades per day average');
      } else if (tradesPerDay > 3) {
        characteristics.push('Active: 3-10 trades per day average');
      } else {
        characteristics.push('Patient: Less than 3 trades per day');
      }
    }
  }

  // Position analysis
  if (positions.length > 0) {
    const avgPositionSize = positions.reduce((s, p) => s + (p.currentValue || p.size * (p.curPrice || p.avgPrice)), 0) / positions.length;
    if (avgPositionSize > 1000) {
      characteristics.push('Large positions: Average position value > $1,000');
    }

    const winningPositions = positions.filter(p => (p.cashPnl || 0) > 0).length;
    const winRate = (winningPositions / positions.length) * 100;
    if (winRate > 60) {
      characteristics.push(`High win rate: ${winRate.toFixed(1)}% of positions profitable`);
    }
  }

  console.log('\n   Strategy Profile:');
  for (const char of characteristics) {
    console.log(`   - ${char}`);
  }

  // ===== 8. Summary & Conclusion =====
  console.log('\n' + '='.repeat(60));
  console.log('8. SUMMARY & CONCLUSION');
  console.log('='.repeat(60));

  try {
    const profile = await sdk.wallets.getWalletProfile(TARGET_ADDRESS);

    console.log(`
   WALLET ANALYSIS SUMMARY
   =======================
   Address: ${TARGET_ADDRESS}

   Performance:
   - Total PnL: $${profile.totalPnL.toLocaleString('en-US', { maximumFractionDigits: 2 })}
   - Smart Score: ${profile.smartScore}/100
   - Active Positions: ${profile.positionCount}

   Trading Activity:
   - Total Trades: ${activities.length}
   - Buy Orders: ${activities.filter(a => a.side === 'BUY').length}
   - Sell Orders: ${activities.filter(a => a.side === 'SELL').length}
   - Unique Markets: ${new Set(activities.map(a => a.conditionId)).size}

   Key Strategy Traits:
${characteristics.map(c => `   - ${c}`).join('\n')}
`);

    // Final conclusion
    let conclusion = '';
    if (profile.smartScore >= 70) {
      conclusion = 'This appears to be a sophisticated, high-performing trader with strong market insight.';
    } else if (profile.smartScore >= 50) {
      conclusion = 'This is an active trader with moderate success across various markets.';
    } else if (profile.smartScore >= 30) {
      conclusion = 'This trader shows mixed results and may be learning or experimenting with strategies.';
    } else {
      conclusion = 'This appears to be a newer or less experienced trader in the Polymarket ecosystem.';
    }

    console.log(`   CONCLUSION:`);
    console.log(`   ${conclusion}`);

  } catch (error) {
    console.log(`   Error generating summary: ${(error as Error).message}`);
  }

  console.log('\n' + '='.repeat(80));
  console.log('END OF ANALYSIS');
  console.log('='.repeat(80) + '\n');
}

main().catch(console.error);
