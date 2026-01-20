#!/usr/bin/env npx tsx
/**
 * 查看历史交易记录
 */

import { PolymarketSDK } from '../src/index.js';

async function main() {
  const privateKey = process.env.POLY_PRIVKEY || process.env.PRIVATE_KEY;

  if (!privateKey) {
    console.log('Please set POLY_PRIVKEY');
    process.exit(1);
  }

  const sdk = new PolymarketSDK({ privateKey });
  await sdk.start();

  const address = sdk.tradingService['wallet'].address;
  console.log(`Wallet: ${address}\n`);

  // 获取交易历史
  console.log('Fetching trade history...\n');

  try {
    const activities = await sdk.dataApi.getActivity(address, {
      limit: 100,
      type: 'TRADE'
    });

    if (activities.length === 0) {
      console.log('No trade history found');
      sdk.stop();
      return;
    }

    // 按市场分组
    const byMarket = new Map<string, any[]>();

    for (const act of activities) {
      const a = act as any;
      const title = a.title || a.market?.question || a.conditionId?.slice(0, 20) || 'Unknown';

      if (!byMarket.has(title)) {
        byMarket.set(title, []);
      }
      byMarket.get(title)!.push(a);
    }

    console.log('═'.repeat(70));
    console.log('                    TRADE HISTORY');
    console.log('═'.repeat(70));

    let totalSpent = 0;
    let totalReceived = 0;

    for (const [market, trades] of byMarket.entries()) {
      // 只显示 15 分钟市场
      const slug = trades[0]?.slug || trades[0]?.market?.slug || '';
      const is15m = slug.includes('updown') || slug.includes('15m') || market.includes('Up or Down');

      if (!is15m) continue;

      console.log(`\n${market.slice(0, 60)}`);
      console.log('─'.repeat(60));

      for (const t of trades) {
        const side = t.side || t.type || '?';
        // 正确解析 outcome
        let outcome = 'UNKNOWN';
        if (t.outcome) {
          outcome = t.outcome.toUpperCase();
          if (outcome === 'YES') outcome = 'UP';
          if (outcome === 'NO') outcome = 'DOWN';
        } else if (typeof t.outcomeIndex === 'number') {
          outcome = t.outcomeIndex === 0 ? 'UP' : 'DOWN';
        }

        const size = parseFloat(t.size || t.amount || 0);
        const price = parseFloat(t.price || t.avgPrice || 0);
        const value = size * price;
        const time = t.timestamp ? new Date(t.timestamp * 1000).toLocaleTimeString() : '';

        // 打印原始数据用于调试
        const debug = `[outcome=${t.outcome}, idx=${t.outcomeIndex}]`;

        if (side === 'BUY') {
          totalSpent += value;
          console.log(`  ${time} BUY  ${outcome.padEnd(5)} ${size.toFixed(2)} @ $${price.toFixed(4)} = $${value.toFixed(2)} ${debug}`);
        } else if (side === 'SELL') {
          totalReceived += value;
          console.log(`  ${time} SELL ${outcome.padEnd(5)} ${size.toFixed(2)} @ $${price.toFixed(4)} = $${value.toFixed(2)} ${debug}`);
        } else {
          console.log(`  ${time} ${side} ${outcome} ${size} @ ${price} ${debug}`);
        }
      }
    }

    console.log('\n' + '═'.repeat(70));
    console.log('SUMMARY');
    console.log('═'.repeat(70));
    console.log(`Total Spent (BUY):     $${totalSpent.toFixed(2)}`);
    console.log(`Total Received (SELL): $${totalReceived.toFixed(2)}`);
    console.log(`Net P&L:               $${(totalReceived - totalSpent).toFixed(2)}`);

  } catch (e: any) {
    console.log(`Error: ${e.message}`);
  }

  sdk.stop();
}

main().catch(console.error);
