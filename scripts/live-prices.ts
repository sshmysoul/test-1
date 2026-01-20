/**
 * 实时价格监控 - 命令行版本
 * 每秒刷新显示所有币种价格
 */
import { PolymarketSDK } from '../src/index.js';
import type { DipArbMarketConfig } from '../src/services/dip-arb-types.js';

type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';

interface CoinData {
  market: DipArbMarketConfig | null;
  upPrice: number;
  downPrice: number;
  endTime: Date | null;
}

const coinData: Map<Coin, CoinData> = new Map();
const coins: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];

coins.forEach(coin => {
  coinData.set(coin, {
    market: null,
    upPrice: 0,
    downPrice: 0,
    endTime: null,
  });
});

async function main() {
  console.log('=== Polymarket 15M 实时价格监控 ===\n');
  console.log('初始化 SDK...');

  const sdk = new PolymarketSDK();

  // 连接 WebSocket
  console.log('连接 WebSocket...');
  sdk.connect();

  // 等待连接
  await new Promise(resolve => setTimeout(resolve, 2000));
  console.log('WebSocket 已连接\n');

  // 扫描市场并订阅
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

      if (markets.length > 0) {
        const market = markets[0];
        const data = coinData.get(coin)!;
        data.market = market;
        data.endTime = market.endTime;

        // 获取初始价格
        const fullMarket = await sdk.markets.getMarket(market.conditionId);
        const upToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'up');
        const downToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'down');

        if (upToken && downToken) {
          data.upPrice = upToken.price;
          data.downPrice = downToken.price;
        }

        console.log(`${coin}: 找到市场 ${market.slug}`);
        console.log(`  初始价格: UP=$${data.upPrice.toFixed(3)}, DOWN=$${data.downPrice.toFixed(3)}`);

        // 订阅实时更新
        sdk.realtime.subscribeMarkets([market.upTokenId, market.downTokenId], {
          onOrderbook: (book: any) => {
            const isUp = book.tokenId === market.upTokenId || book.asset_id === market.upTokenId;
            const isDown = book.tokenId === market.downTokenId || book.asset_id === market.downTokenId;

            if (isUp && book.asks?.length > 0) {
              data.upPrice = parseFloat(book.asks[0].price);
            }
            if (isDown && book.asks?.length > 0) {
              data.downPrice = parseFloat(book.asks[0].price);
            }
          },
        });
      } else {
        console.log(`${coin}: 没有活跃市场`);
      }
    } catch (error) {
      console.log(`${coin}: 错误 - ${error}`);
    }
  }

  console.log('\n开始监控价格 (按 Ctrl+C 退出)...\n');

  // 每秒打印价格
  setInterval(() => {
    console.clear();
    console.log('=== Polymarket 15M 实时价格 ===');
    console.log(`时间: ${new Date().toLocaleTimeString()}\n`);
    console.log('Coin     UP       DOWN     Sum      Profit   剩余时间');
    console.log('─'.repeat(60));

    coins.forEach(coin => {
      const data = coinData.get(coin)!;
      const sum = data.upPrice + data.downPrice;
      const profit = 1 - sum;
      const profitStr = profit >= 0 ? `+${(profit * 100).toFixed(2)}%` : `${(profit * 100).toFixed(2)}%`;

      let timeLeft = '--:--';
      if (data.endTime) {
        const ms = data.endTime.getTime() - Date.now();
        if (ms > 0) {
          const mins = Math.floor(ms / 60000);
          const secs = Math.floor((ms % 60000) / 1000);
          timeLeft = `${mins}:${secs.toString().padStart(2, '0')}`;
        }
      }

      const signal = profit > 0.05 ? '🟢' : profit > 0.02 ? '🟡' : profit > 0 ? '⚪' : '🔴';

      console.log(
        `${coin.padEnd(8)} $${data.upPrice.toFixed(3).padStart(6)}  $${data.downPrice.toFixed(3).padStart(6)}  $${sum.toFixed(3).padStart(5)}  ${profitStr.padStart(7)}   ${timeLeft}  ${signal}`
      );
    });

    console.log('\n信号: 🟢 STRONG (>5%)  🟡 GOOD (2-5%)  ⚪ WEAK (0-2%)  🔴 NONE (<0%)');
  }, 1000);
}

main().catch(console.error);
