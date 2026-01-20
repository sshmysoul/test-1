/**
 * 实时 Bid/Ask 价格监控
 * 显示真实的买卖价格
 */
import { PolymarketSDK } from '../src/index.js';
import type { DipArbMarketConfig } from '../src/services/dip-arb-types.js';

type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';

interface CoinData {
  market: DipArbMarketConfig | null;
  upAsk: number;
  upBid: number;
  downAsk: number;
  downBid: number;
  endTime: Date | null;
}

const coinData: Map<Coin, CoinData> = new Map();
const coins: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];

coins.forEach(coin => {
  coinData.set(coin, {
    market: null,
    upAsk: 0,
    upBid: 0,
    downAsk: 0,
    downBid: 0,
    endTime: null,
  });
});

async function main() {
  console.log('=== Polymarket 15M Bid/Ask 实时监控 ===\n');

  const sdk = new PolymarketSDK();

  // 连接 WebSocket
  console.log('连接 WebSocket...');
  sdk.connect();
  await new Promise(resolve => setTimeout(resolve, 2000));
  console.log('已连接\n');

  // 扫描市场
  console.log('扫描市场...\n');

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
        console.log(`${coin}: 没有活跃市场`);
        continue;
      }

      const market = markets[0];
      const data = coinData.get(coin)!;
      data.market = market;
      data.endTime = market.endTime;

      console.log(`${coin}: 找到市场 ${market.slug}`);

      // 订阅实时价格
      sdk.realtime.subscribeMarkets([market.upTokenId, market.downTokenId], {
        onOrderbook: (book: any) => {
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
      console.log(`${coin}: 错误 - ${error}`);
    }
  }

  console.log('\n开始监控 (Ctrl+C 退出)...\n');

  // 每秒打印
  setInterval(() => {
    console.clear();
    console.log('=== Polymarket 15M Bid/Ask 实时价格 ===');
    console.log(`时间: ${new Date().toLocaleTimeString()}\n`);
    console.log('Coin   │ UP Ask  UP Bid │ DN Ask  DN Bid │ BuySum  │ Profit  │ Time');
    console.log('───────┼────────────────┼────────────────┼─────────┼─────────┼──────');

    coins.forEach(coin => {
      const data = coinData.get(coin)!;

      // 买入成本 = UP Ask + DOWN Ask
      const buySum = data.upAsk + data.downAsk;
      const profit = 1 - buySum;
      const profitStr = buySum > 0 ? `${profit >= 0 ? '+' : ''}${(profit * 100).toFixed(1)}%` : '  N/A';

      let timeLeft = '--:--';
      if (data.endTime) {
        const ms = data.endTime.getTime() - Date.now();
        if (ms > 0) {
          const mins = Math.floor(ms / 60000);
          const secs = Math.floor((ms % 60000) / 1000);
          timeLeft = `${mins}:${secs.toString().padStart(2, '0')}`;
        }
      }

      // 信号
      const signal = profit > 0.05 ? '🟢' : profit > 0.02 ? '🟡' : profit > 0 ? '⚪' : '🔴';

      console.log(
        `${coin.padEnd(6)} │ ${data.upAsk.toFixed(2).padStart(6)}  ${data.upBid.toFixed(2).padStart(6)} │ ` +
        `${data.downAsk.toFixed(2).padStart(6)}  ${data.downBid.toFixed(2).padStart(6)} │ ` +
        `$${buySum.toFixed(3).padStart(6)} │ ${profitStr.padStart(7)} │ ${timeLeft} ${signal}`
      );
    });

    console.log('\n套利逻辑: 买入成本 = UP_Ask + DOWN_Ask');
    console.log('         如果 BuySum < $1.00，买入两边后 merge 可获利');
    console.log('\n信号: 🟢 >5%  🟡 2-5%  ⚪ 0-2%  🔴 无套利');
  }, 1000);
}

main().catch(console.error);
