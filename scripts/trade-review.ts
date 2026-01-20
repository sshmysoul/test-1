#!/usr/bin/env npx tsx
/**
 * 交易复盘脚本 - Trade Review Script
 *
 * 显示所有历史交易的详细复盘，包括每笔交易的盈亏分析
 *
 * ✅ 修复：正确识别已赎回/已结算的仓位，避免重复显示
 */

import { PolymarketSDK, type ClosedPosition } from '../src/index.js';

interface TradeRecord {
  timestamp: Date;
  type: string;
  side: string;
  market: string;
  conditionId: string;
  outcome: string;
  size: number;
  price: number;
  usdcValue: number;
  txHash?: string;
}

interface MarketTradeSummary {
  market: string;
  conditionId: string;
  outcome: string;
  trades: TradeRecord[];
  totalBought: number;
  totalSold: number;
  avgBuyPrice: number;
  avgSellPrice: number;
  buyShares: number;
  sellShares: number;
  remainingShares: number;
  realizedPnl: number;
  unrealizedPnl: number;
  status: 'open' | 'closed' | 'settled';  // 添加 'settled' 状态
  settledPnl?: number;  // 结算盈亏（来自 API）
  settlementPrice?: number;  // 结算价格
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
  console.log('                          交易复盘分析 TRADE REVIEW');
  console.log('═'.repeat(80));
  console.log(`\n钱包地址: ${address}`);
  console.log(`分析时间: ${new Date().toLocaleString('zh-CN')}\n`);

  try {
    // 1. 获取所有交易活动
    console.log('正在获取历史交易数据...\n');

    const allActivities = await sdk.dataApi.getAllActivity(address, {
      type: 'TRADE',
    }, 10000);

    if (allActivities.length === 0) {
      console.log('未找到任何交易记录');
      sdk.stop();
      return;
    }

    console.log(`共找到 ${allActivities.length} 笔交易记录\n`);

    // 2. 获取已平仓/已结算数据
    let closedPositions: ClosedPosition[] = [];
    try {
      closedPositions = await sdk.dataApi.getClosedPositions(address, { limit: 500 });
      console.log(`共找到 ${closedPositions.length} 个已结算仓位\n`);
    } catch (e) {
      console.log('获取已平仓数据失败，继续分析...');
    }

    // ✅ FIX: 构建已结算仓位的 Map (conditionId + outcome -> ClosedPosition)
    const settledMap = new Map<string, ClosedPosition>();
    for (const pos of closedPositions) {
      // 使用 conditionId + outcome 作为 key
      const outcome = (pos as any).outcome || '';
      const key = `${pos.conditionId}_${outcome}`.toLowerCase();
      settledMap.set(key, pos);

      // 也用 title 中提取的信息作为备用 key
      if (pos.title) {
        const titleKey = `${pos.title}_${outcome}`.toLowerCase();
        settledMap.set(titleKey, pos);
      }
    }

    // 3. 按市场分组
    const marketMap = new Map<string, TradeRecord[]>();

    for (const act of allActivities) {
      const a = act as any;
      const key = `${a.conditionId}_${a.outcome || a.asset}`;

      const record: TradeRecord = {
        timestamp: new Date(a.timestamp * 1000),
        type: a.type || 'TRADE',
        side: a.side || 'UNKNOWN',
        market: a.title || a.market?.question || '未知市场',
        conditionId: a.conditionId,
        outcome: a.outcome || 'Unknown',
        size: parseFloat(a.size) || 0,
        price: parseFloat(a.price) || 0,
        usdcValue: a.usdcSize || (parseFloat(a.size) * parseFloat(a.price)),
        txHash: a.transactionHash,
      };

      if (!marketMap.has(key)) {
        marketMap.set(key, []);
      }
      marketMap.get(key)!.push(record);
    }

    // 4. 分析每个市场的交易
    const summaries: MarketTradeSummary[] = [];

    for (const [key, trades] of marketMap.entries()) {
      // 按时间排序
      trades.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

      const buys = trades.filter(t => t.side === 'BUY');
      const sells = trades.filter(t => t.side === 'SELL');

      const totalBought = buys.reduce((sum, t) => sum + t.usdcValue, 0);
      const totalSold = sells.reduce((sum, t) => sum + t.usdcValue, 0);
      const buyShares = buys.reduce((sum, t) => sum + t.size, 0);
      const sellShares = sells.reduce((sum, t) => sum + t.size, 0);

      const avgBuyPrice = buyShares > 0 ? totalBought / buyShares : 0;
      const avgSellPrice = sellShares > 0 ? totalSold / sellShares : 0;
      const remainingShares = buyShares - sellShares;

      // 计算已实现盈亏
      const soldAtProfit = sellShares * avgSellPrice;
      const costOfSold = sellShares * avgBuyPrice;
      const realizedPnl = soldAtProfit - costOfSold;

      // ✅ FIX: 检查是否已结算
      const conditionId = trades[0].conditionId;
      const outcome = trades[0].outcome;
      const lookupKey = `${conditionId}_${outcome}`.toLowerCase();
      const titleKey = `${trades[0].market}_${outcome}`.toLowerCase();

      const settledPos = settledMap.get(lookupKey) || settledMap.get(titleKey);

      let status: 'open' | 'closed' | 'settled' = 'open';
      let settledPnl: number | undefined;
      let settlementPrice: number | undefined;

      if (settledPos) {
        // ✅ 已结算
        status = 'settled';
        settledPnl = settledPos.realizedPnl;
        settlementPrice = settledPos.curPrice;
      } else if (remainingShares <= 0.01) {
        status = 'closed';
      } else if (sellShares > 0) {
        status = 'open';  // 部分卖出但未结算
      }

      summaries.push({
        market: trades[0].market,
        conditionId,
        outcome,
        trades,
        totalBought,
        totalSold,
        avgBuyPrice,
        avgSellPrice,
        buyShares,
        sellShares,
        remainingShares,
        realizedPnl,
        unrealizedPnl: 0,
        status,
        settledPnl,
        settlementPrice,
      });
    }

    // 5. 分离已结算和未结算
    const settledSummaries = summaries.filter(s => s.status === 'settled');
    const openSummaries = summaries.filter(s => s.status !== 'settled');

    // 按最近交易时间排序
    settledSummaries.sort((a, b) => {
      const aTime = a.trades[a.trades.length - 1].timestamp.getTime();
      const bTime = b.trades[b.trades.length - 1].timestamp.getTime();
      return bTime - aTime;
    });

    openSummaries.sort((a, b) => {
      const aTime = a.trades[a.trades.length - 1].timestamp.getTime();
      const bTime = b.trades[b.trades.length - 1].timestamp.getTime();
      return bTime - aTime;
    });

    // 6. 显示已结算的交易
    if (settledSummaries.length > 0) {
      console.log('═'.repeat(80));
      console.log('                          已结算交易 (SETTLED)');
      console.log('═'.repeat(80));

      let settledTotalPnl = 0;
      let settledWins = 0;
      let settledLosses = 0;

      console.log(`\n  ${'市场'.padEnd(45)} ${'选项'.padEnd(8)} ${'成本'.padStart(10)} ${'盈亏'.padStart(12)} ${'结果'.padStart(6)}`);
      console.log(`  ${'─'.repeat(85)}`);

      for (const summary of settledSummaries) {
        const pnl = summary.settledPnl ?? 0;
        settledTotalPnl += pnl;

        if (pnl > 0) settledWins++;
        else if (pnl < 0) settledLosses++;

        const pnlStr = pnl >= 0 ? `+$${pnl.toFixed(2)}` : `-$${Math.abs(pnl).toFixed(2)}`;
        const resultStr = pnl > 0 ? '✅ 赢' : pnl < 0 ? '❌ 输' : '➖ 平';
        const costStr = `$${summary.totalBought.toFixed(2)}`;

        console.log(`  ${summary.market.slice(0, 43).padEnd(45)} ${summary.outcome.padEnd(8)} ${costStr.padStart(10)} ${pnlStr.padStart(12)} ${resultStr.padStart(6)}`);
      }

      console.log(`\n  ${'─'.repeat(85)}`);
      console.log(`  已结算汇总: ${settledSummaries.length} 笔 | 赢 ${settledWins} | 输 ${settledLosses} | 胜率 ${((settledWins / (settledWins + settledLosses)) * 100).toFixed(1)}%`);
      console.log(`  已结算盈亏: ${settledTotalPnl >= 0 ? '+' : ''}$${settledTotalPnl.toFixed(2)}`);
    }

    // 7. 显示当前持仓（未结算）
    if (openSummaries.length > 0) {
      console.log(`\n\n${'═'.repeat(80)}`);
      console.log('                          当前持仓 (OPEN)');
      console.log('═'.repeat(80));

      let totalOpenCost = 0;

      console.log(`\n  ${'市场'.padEnd(45)} ${'选项'.padEnd(8)} ${'数量'.padStart(10)} ${'均价'.padStart(10)} ${'成本'.padStart(10)}`);
      console.log(`  ${'─'.repeat(85)}`);

      for (const summary of openSummaries) {
        const cost = summary.remainingShares * summary.avgBuyPrice;
        totalOpenCost += cost;

        console.log(`  ${summary.market.slice(0, 43).padEnd(45)} ${summary.outcome.padEnd(8)} ${summary.remainingShares.toFixed(2).padStart(10)} $${summary.avgBuyPrice.toFixed(4).padStart(9)} $${cost.toFixed(2).padStart(9)}`);
      }

      console.log(`\n  ${'─'.repeat(85)}`);
      console.log(`  当前持仓: ${openSummaries.length} 笔 | 总成本: $${totalOpenCost.toFixed(2)}`);
    }

    // 8. 总体汇总
    console.log(`\n\n${'═'.repeat(80)}`);
    console.log('                          总体汇总 SUMMARY');
    console.log(`${'═'.repeat(80)}\n`);

    const settledTotalPnl = settledSummaries.reduce((s, p) => s + (p.settledPnl ?? 0), 0);
    const settledWins = settledSummaries.filter(s => (s.settledPnl ?? 0) > 0).length;
    const settledLosses = settledSummaries.filter(s => (s.settledPnl ?? 0) < 0).length;
    const totalOpenCost = openSummaries.reduce((s, p) => s + (p.remainingShares * p.avgBuyPrice), 0);

    console.log(`  交易统计:`);
    console.log(`    已结算交易:    ${settledSummaries.length} 笔`);
    console.log(`    当前持仓:      ${openSummaries.length} 笔`);
    console.log(`    总交易笔数:    ${allActivities.length}`);

    console.log(`\n  盈亏分析 (已结算):`);
    console.log(`    盈利次数:      ${settledWins}`);
    console.log(`    亏损次数:      ${settledLosses}`);
    console.log(`    胜率:          ${settledWins + settledLosses > 0 ? ((settledWins / (settledWins + settledLosses)) * 100).toFixed(1) : 0}%`);
    console.log(`    已实现盈亏:    ${settledTotalPnl >= 0 ? '+' : ''}$${settledTotalPnl.toFixed(2)}`);

    if (settledWins > 0) {
      const wins = settledSummaries.filter(s => (s.settledPnl ?? 0) > 0);
      const avgWin = wins.reduce((s, w) => s + (w.settledPnl ?? 0), 0) / wins.length;
      console.log(`    平均盈利:      +$${avgWin.toFixed(2)}`);
    }
    if (settledLosses > 0) {
      const losses = settledSummaries.filter(s => (s.settledPnl ?? 0) < 0);
      const avgLoss = losses.reduce((s, l) => s + (l.settledPnl ?? 0), 0) / losses.length;
      console.log(`    平均亏损:      $${avgLoss.toFixed(2)}`);
    }

    console.log(`\n  持仓状态:`);
    console.log(`    当前持仓数:    ${openSummaries.length}`);
    console.log(`    持仓成本:      $${totalOpenCost.toFixed(2)}`);

    // 最佳和最差交易
    if (settledSummaries.length > 0) {
      const topWinners = [...settledSummaries]
        .filter(s => (s.settledPnl ?? 0) > 0)
        .sort((a, b) => (b.settledPnl ?? 0) - (a.settledPnl ?? 0))
        .slice(0, 5);

      const topLosers = [...settledSummaries]
        .filter(s => (s.settledPnl ?? 0) < 0)
        .sort((a, b) => (a.settledPnl ?? 0) - (b.settledPnl ?? 0))
        .slice(0, 5);

      if (topWinners.length > 0) {
        console.log(`\n  最佳交易 TOP ${topWinners.length}:`);
        for (const t of topWinners) {
          console.log(`    +$${(t.settledPnl ?? 0).toFixed(2).padStart(8)} | ${t.market.slice(0, 50)}`);
        }
      }

      if (topLosers.length > 0) {
        console.log(`\n  最差交易 TOP ${topLosers.length}:`);
        for (const t of topLosers) {
          console.log(`    -$${Math.abs(t.settledPnl ?? 0).toFixed(2).padStart(8)} | ${t.market.slice(0, 50)}`);
        }
      }
    }

    console.log(`\n${'═'.repeat(80)}`);
    console.log('                          复盘结束');
    console.log(`${'═'.repeat(80)}\n`);

  } catch (error: any) {
    console.error(`\n错误: ${error.message}`);
    if (error.stack) {
      console.error(error.stack);
    }
  }

  sdk.stop();
}

main().catch(console.error);
