#!/usr/bin/env npx tsx
/**
 * 交易复盘脚本 V2 - 按市场配对分析
 *
 * 针对双边对冲策略，将同一市场的Up/Down配对计算净盈亏
 */

import { PolymarketSDK, type ClosedPosition } from '../src/index.js';

interface MarketPair {
  market: string;
  timeSlot: string;
  upPosition?: ClosedPosition;
  downPosition?: ClosedPosition;
  upCost: number;
  downCost: number;
  upPnl: number;
  downPnl: number;
  netPnl: number;
  winner: 'UP' | 'DOWN' | 'UNKNOWN';
}

function extractTimeSlot(title: string): string {
  // Extract time slot from title like "Bitcoin Up or Down - January 9, 12:30PM-12:45PM ET"
  const match = title.match(/(\d+:\d+[AP]M-\d+:\d+[AP]M)/);
  return match ? match[1] : 'Unknown';
}

function extractAsset(title: string): string {
  // Extract asset name
  const match = title.match(/^(\w+)\s+Up or Down/);
  return match ? match[1] : 'Unknown';
}

async function main() {
  const privateKey = process.env.POLY_PRIVKEY || process.env.PRIVATE_KEY;

  if (!privateKey) {
    console.log('请设置 POLY_PRIVKEY 环境变量');
    process.exit(1);
  }

  const sdk = new PolymarketSDK({ privateKey });
  await sdk.start();

  const address = sdk.tradingService['wallet'].address;

  console.log('═'.repeat(80));
  console.log('                    交易复盘分析 V2 - 按市场配对');
  console.log('═'.repeat(80));
  console.log(`\n钱包地址: ${address}`);
  console.log(`分析时间: ${new Date().toLocaleString('zh-CN')}\n`);

  try {
    // 获取所有交易活动用于计算成本
    const activities = await sdk.dataApi.getAllActivity(address, { type: 'TRADE' }, 10000);

    // 获取已平仓数据
    const closedPositions = await sdk.dataApi.getClosedPositions(address, { limit: 500 });

    if (closedPositions.length === 0) {
      console.log('未找到已平仓记录');
      sdk.stop();
      return;
    }

    console.log(`共找到 ${closedPositions.length} 个已平仓仓位\n`);

    // 按市场+时间段分组
    const marketPairs = new Map<string, MarketPair>();

    for (const pos of closedPositions) {
      const asset = extractAsset(pos.title);
      const timeSlot = extractTimeSlot(pos.title);
      const key = `${asset}_${timeSlot}`;

      if (!marketPairs.has(key)) {
        marketPairs.set(key, {
          market: `${asset} ${timeSlot}`,
          timeSlot,
          upCost: 0,
          downCost: 0,
          upPnl: 0,
          downPnl: 0,
          netPnl: 0,
          winner: 'UNKNOWN',
        });
      }

      const pair = marketPairs.get(key)!;

      // 判断是Up还是Down仓位
      const outcome = pos.outcome?.toLowerCase() || '';
      const isUp = outcome === 'yes' || outcome === 'up';
      const isDown = outcome === 'no' || outcome === 'down';

      // 计算成本（从活动中查找）
      const relatedActivities = activities.filter(
        (a: any) => a.conditionId === pos.conditionId && a.outcome?.toLowerCase() === outcome
      );
      const cost = relatedActivities.reduce((sum: number, a: any) => {
        if (a.side === 'BUY') {
          return sum + (a.usdcSize || a.size * a.price);
        }
        return sum;
      }, 0);

      if (isUp) {
        pair.upPosition = pos;
        pair.upPnl = pos.realizedPnl;
        pair.upCost = cost || (pos.totalBought || pos.avgPrice * (pos.size || 10));
        if (pos.curPrice === 1) pair.winner = 'UP';
      } else if (isDown) {
        pair.downPosition = pos;
        pair.downPnl = pos.realizedPnl;
        pair.downCost = cost || (pos.totalBought || pos.avgPrice * (pos.size || 10));
        if (pos.curPrice === 1) pair.winner = 'DOWN';
      }

      pair.netPnl = pair.upPnl + pair.downPnl;
    }

    // 显示配对分析
    console.log('═'.repeat(80));
    console.log('                         按市场配对分析');
    console.log('═'.repeat(80));

    const pairs = Array.from(marketPairs.values()).sort((a, b) => b.netPnl - a.netPnl);

    let totalNetPnl = 0;
    let winningMarkets = 0;
    let losingMarkets = 0;

    console.log(`\n${'市场'.padEnd(35)} ${'赢家'.padEnd(6)} ${'Up盈亏'.padStart(10)} ${'Down盈亏'.padStart(10)} ${'净盈亏'.padStart(12)}`);
    console.log('─'.repeat(80));

    for (const pair of pairs) {
      const upPnlStr = pair.upPnl >= 0 ? `+$${pair.upPnl.toFixed(2)}` : `-$${Math.abs(pair.upPnl).toFixed(2)}`;
      const downPnlStr = pair.downPnl >= 0 ? `+$${pair.downPnl.toFixed(2)}` : `-$${Math.abs(pair.downPnl).toFixed(2)}`;
      const netPnlStr = pair.netPnl >= 0 ? `+$${pair.netPnl.toFixed(2)}` : `-$${Math.abs(pair.netPnl).toFixed(2)}`;

      console.log(
        `${pair.market.padEnd(35)} ${pair.winner.padEnd(6)} ${upPnlStr.padStart(10)} ${downPnlStr.padStart(10)} ${netPnlStr.padStart(12)}`
      );

      totalNetPnl += pair.netPnl;
      if (pair.netPnl > 0) winningMarkets++;
      else if (pair.netPnl < 0) losingMarkets++;
    }

    // 统计汇总
    console.log('\n' + '═'.repeat(80));
    console.log('                              汇总分析');
    console.log('═'.repeat(80));

    console.log(`\n  交易市场数:     ${pairs.length}`);
    console.log(`  盈利市场:       ${winningMarkets} (${((winningMarkets / pairs.length) * 100).toFixed(1)}%)`);
    console.log(`  亏损市场:       ${losingMarkets} (${((losingMarkets / pairs.length) * 100).toFixed(1)}%)`);
    console.log(`  持平市场:       ${pairs.length - winningMarkets - losingMarkets}`);

    const avgProfit = winningMarkets > 0
      ? pairs.filter(p => p.netPnl > 0).reduce((s, p) => s + p.netPnl, 0) / winningMarkets
      : 0;
    const avgLoss = losingMarkets > 0
      ? pairs.filter(p => p.netPnl < 0).reduce((s, p) => s + p.netPnl, 0) / losingMarkets
      : 0;

    console.log(`\n  平均盈利:       +$${avgProfit.toFixed(2)}`);
    console.log(`  平均亏损:       $${avgLoss.toFixed(2)}`);
    console.log(`  盈亏比:         ${avgLoss !== 0 ? Math.abs(avgProfit / avgLoss).toFixed(2) : 'N/A'}`);

    const totalNetStr = totalNetPnl >= 0 ? `+$${totalNetPnl.toFixed(2)}` : `-$${Math.abs(totalNetPnl).toFixed(2)}`;
    console.log(`\n  ${'─'.repeat(40)}`);
    console.log(`  总净盈亏:       ${totalNetStr}`);

    // 成本分析
    const totalUpCost = pairs.reduce((s, p) => s + p.upCost, 0);
    const totalDownCost = pairs.reduce((s, p) => s + p.downCost, 0);
    const totalCost = totalUpCost + totalDownCost;
    const roi = totalCost > 0 ? (totalNetPnl / totalCost) * 100 : 0;

    console.log(`\n  投入成本分析:`);
    console.log(`    Up 方向成本:   $${totalUpCost.toFixed(2)}`);
    console.log(`    Down 方向成本: $${totalDownCost.toFixed(2)}`);
    console.log(`    总成本:        $${totalCost.toFixed(2)}`);
    console.log(`    ROI:           ${roi.toFixed(2)}%`);

    // 策略分析
    console.log('\n' + '═'.repeat(80));
    console.log('                              策略复盘');
    console.log('═'.repeat(80));

    // 分析每笔交易的入场价格
    console.log('\n  【入场价格分析】\n');
    console.log(`  ${'市场'.padEnd(30)} ${'Up价格'.padStart(10)} ${'Down价格'.padStart(10)} ${'总成本'.padStart(10)} ${'结果'.padStart(8)}`);
    console.log('  ' + '─'.repeat(72));

    for (const pair of pairs) {
      const upPrice = pair.upPosition?.avgPrice || 0;
      const downPrice = pair.downPosition?.avgPrice || 0;
      const totalPrice = upPrice + downPrice;
      const resultStr = pair.netPnl >= 0 ? '盈利' : '亏损';

      console.log(
        `  ${pair.market.slice(0, 28).padEnd(30)} $${upPrice.toFixed(4).padStart(9)} $${downPrice.toFixed(4).padStart(9)} $${totalPrice.toFixed(4).padStart(9)} ${resultStr.padStart(8)}`
      );
    }

    // 理论分析
    console.log('\n  【策略说明】');
    console.log('  ─'.repeat(35));
    console.log('  你采用的是双边对冲策略：同时买入Up和Down两个方向');
    console.log('  理论上，如果 Up价格 + Down价格 < $1.00，则有套利空间');
    console.log('  如果 Up价格 + Down价格 > $1.00，则无论结果如何都会亏损');
    console.log('');
    console.log('  【关键指标】');
    const avgTotalPrice = pairs.reduce((s, p) => s + (p.upPosition?.avgPrice || 0) + (p.downPosition?.avgPrice || 0), 0) / pairs.length;
    console.log(`    平均总入场价格: $${avgTotalPrice.toFixed(4)}`);
    console.log(`    理论盈亏点: $1.00`);
    console.log(`    平均每笔超额/节省: $${(1 - avgTotalPrice).toFixed(4)}`);

    // 建议
    console.log('\n  【改进建议】');
    console.log('  ─'.repeat(35));
    if (totalNetPnl < 0) {
      console.log('  1. 当前策略整体亏损，建议检查入场时机');
      console.log('  2. 确保 Up + Down 总价格 < $0.98 才入场（预留手续费）');
      console.log('  3. 考虑只做单边，选择概率被低估的一方');
    } else {
      console.log('  1. 策略整体盈利，继续保持');
      console.log('  2. 可以适当增加仓位提高收益');
    }

    console.log('\n' + '═'.repeat(80));
    console.log('                              复盘结束');
    console.log('═'.repeat(80) + '\n');

  } catch (error: any) {
    console.error(`\n错误: ${error.message}`);
    if (error.stack) {
      console.error(error.stack);
    }
  }

  sdk.stop();
}

main().catch(console.error);
