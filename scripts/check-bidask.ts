/**
 * 检查 Bid/Ask 价格 - 一次性输出
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  console.log('=== Polymarket 15M Bid/Ask 价格检查 ===\n');

  const sdk = new PolymarketSDK();
  const coins = ['BTC', 'ETH', 'SOL', 'XRP'] as const;

  // 连接 WebSocket
  console.log('连接 WebSocket...');
  sdk.connect();
  await new Promise(resolve => setTimeout(resolve, 2000));

  const results: Map<string, any> = new Map();

  for (const coin of coins) {
    try {
      const markets = await sdk.dipArb.scanUpcomingMarkets({
        coin,
        duration: '15m',
        minMinutesUntilEnd: 3,
        maxMinutesUntilEnd: 30,
        limit: 1,
      });

      if (markets.length === 0) {
        results.set(coin, { error: 'No market' });
        continue;
      }

      const market = markets[0];
      results.set(coin, {
        market: market.slug,
        upAsk: 0, upBid: 0,
        downAsk: 0, downBid: 0,
        endTime: market.endTime,
      });

      // 订阅
      sdk.realtime.subscribeMarkets([market.upTokenId, market.downTokenId], {
        onOrderbook: (book: any) => {
          const data = results.get(coin);
          if (!data || data.error) return;

          const isUp = book.tokenId === market.upTokenId;
          const isDown = book.tokenId === market.downTokenId;

          const ask = book.asks?.[0]?.price !== undefined ? parseFloat(book.asks[0].price) : null;
          const bid = book.bids?.[0]?.price !== undefined ? parseFloat(book.bids[0].price) : null;

          if (isUp) {
            if (ask !== null) data.upAsk = ask;
            if (bid !== null) data.upBid = bid;
          } else if (isDown) {
            if (ask !== null) data.downAsk = ask;
            if (bid !== null) data.downBid = bid;
          }
        },
      });
    } catch (error) {
      results.set(coin, { error: String(error) });
    }
  }

  // 等待数据
  console.log('等待数据 (5秒)...\n');
  await new Promise(resolve => setTimeout(resolve, 5000));

  // 打印结果
  console.log('Coin   │ UP Ask  UP Bid │ DN Ask  DN Bid │ BuySum  │ Profit  │ End Time');
  console.log('───────┼────────────────┼────────────────┼─────────┼─────────┼──────────');

  coins.forEach(coin => {
    const data = results.get(coin);
    if (!data) return;

    if (data.error) {
      console.log(`${coin.padEnd(6)} │ ${data.error}`);
      return;
    }

    const buySum = data.upAsk + data.downAsk;
    const profit = 1 - buySum;
    const profitStr = buySum > 0 ? `${profit >= 0 ? '+' : ''}${(profit * 100).toFixed(1)}%` : '  N/A';

    const endTime = data.endTime ? data.endTime.toLocaleTimeString() : 'N/A';

    console.log(
      `${coin.padEnd(6)} │ ${data.upAsk.toFixed(2).padStart(6)}  ${data.upBid.toFixed(2).padStart(6)} │ ` +
      `${data.downAsk.toFixed(2).padStart(6)}  ${data.downBid.toFixed(2).padStart(6)} │ ` +
      `$${buySum.toFixed(3).padStart(6)} │ ${profitStr.padStart(7)} │ ${endTime}`
    );
  });

  console.log('\n套利说明:');
  console.log('  BuySum = UP_Ask + DOWN_Ask (买入两边的成本)');
  console.log('  如果 BuySum < $1.00，买入后 merge 可获得 $(1 - BuySum) 利润');

  process.exit(0);
}

main().catch(console.error);
