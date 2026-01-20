/**
 * 毫秒级实时 Bid/Ask 监控
 * 显示价格和订单数量
 */
import { PolymarketSDK } from '../src/index.js';
import type { DipArbMarketConfig } from '../src/services/dip-arb-types.js';

type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';

interface PriceData {
  ask: number;
  askSize: number;
  bid: number;
  bidSize: number;
  lastUpdate: number;
}

interface CoinData {
  market: DipArbMarketConfig | null;
  up: PriceData;
  down: PriceData;
  endTime: Date | null;
  updateCount: number;
}

const coinData: Map<Coin, CoinData> = new Map();
const coins: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];

const initPriceData = (): PriceData => ({
  ask: 0, askSize: 0, bid: 0, bidSize: 0, lastUpdate: 0
});

coins.forEach(coin => {
  coinData.set(coin, {
    market: null,
    up: initPriceData(),
    down: initPriceData(),
    endTime: null,
    updateCount: 0,
  });
});

let lastRenderTime = 0;
let totalUpdates = 0;

function render() {
  const now = Date.now();
  const fps = lastRenderTime > 0 ? Math.round(1000 / (now - lastRenderTime)) : 0;
  lastRenderTime = now;

  // 使用 ANSI 转义码移动光标到顶部而不是 clear
  process.stdout.write('\x1B[H\x1B[2J');

  console.log('=== Polymarket 15M 毫秒级 Bid/Ask 监控 ===');
  console.log(`时间: ${new Date().toISOString()} | FPS: ${fps} | Updates: ${totalUpdates}\n`);

  console.log('Coin │      UP Token           │      DOWN Token         │ BuySum │ Profit');
  console.log('     │ Ask    [Size]  Bid      │ Ask    [Size]  Bid      │        │');
  console.log('─────┼─────────────────────────┼─────────────────────────┼────────┼────────');

  coins.forEach(coin => {
    const data = coinData.get(coin)!;

    if (!data.market) {
      console.log(`${coin.padEnd(4)} │ No market`);
      return;
    }

    const buySum = data.up.ask + data.down.ask;
    const profit = 1 - buySum;
    const profitStr = buySum > 0 ? `${profit >= 0 ? '+' : ''}${(profit * 100).toFixed(2)}%` : 'N/A';

    // 计算延迟
    const upDelay = data.up.lastUpdate > 0 ? now - data.up.lastUpdate : -1;
    const downDelay = data.down.lastUpdate > 0 ? now - data.down.lastUpdate : -1;

    // 颜色指示
    const signal = profit > 0.03 ? '🟢' : profit > 0.01 ? '🟡' : profit > 0 ? '⚪' : '🔴';

    const upStr = data.up.ask > 0
      ? `${data.up.ask.toFixed(2)} [${data.up.askSize.toFixed(0).padStart(4)}] ${data.up.bid.toFixed(2)}`
      : '  --     --     --  ';

    const downStr = data.down.ask > 0
      ? `${data.down.ask.toFixed(2)} [${data.down.askSize.toFixed(0).padStart(4)}] ${data.down.bid.toFixed(2)}`
      : '  --     --     --  ';

    const buySumStr = buySum > 0 ? `$${buySum.toFixed(3)}` : '  N/A ';

    console.log(
      `${coin.padEnd(4)} │ ${upStr.padEnd(23)} │ ${downStr.padEnd(23)} │ ${buySumStr.padStart(6)} │ ${profitStr.padStart(6)} ${signal}`
    );

    // 显示延迟信息
    if (upDelay >= 0 || downDelay >= 0) {
      const upDelayStr = upDelay >= 0 ? `${upDelay}ms` : 'N/A';
      const downDelayStr = downDelay >= 0 ? `${downDelay}ms` : 'N/A';
      console.log(`     │ Delay: ${upDelayStr.padEnd(15)} │ Delay: ${downDelayStr.padEnd(15)} │ #${data.updateCount}`);
    }
  });

  console.log('\n说明: Ask=卖价(你买入的价格) Bid=买价(你卖出的价格) [Size]=订单数量');
  console.log('套利: BuySum = UP_Ask + DOWN_Ask < $1.00 时有利润空间');
}

async function main() {
  console.log('初始化...\n');

  const sdk = new PolymarketSDK();

  // 扫描所有市场
  console.log('扫描市场...');
  for (const coin of coins) {
    try {
      const markets = await sdk.dipArb.scanUpcomingMarkets({
        coin,
        duration: '15m',
        minMinutesUntilEnd: 2,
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

      console.log(`${coin}: ${market.slug}`);
      console.log(`  UP Token:   ${market.upTokenId}`);
      console.log(`  DOWN Token: ${market.downTokenId}`);
    } catch (error) {
      console.log(`${coin}: 错误 - ${error}`);
    }
  }

  // 连接 WebSocket
  console.log('\n连接 WebSocket...');
  sdk.connect();

  // 等待连接
  await new Promise<void>((resolve) => {
    let attempts = 0;
    const check = setInterval(() => {
      attempts++;
      if (sdk.realtime.isConnected?.() || attempts > 50) {
        clearInterval(check);
        resolve();
      }
    }, 100);
  });

  console.log('WebSocket 已连接\n');

  // 订阅所有市场
  for (const coin of coins) {
    const data = coinData.get(coin)!;
    if (!data.market) continue;

    const market = data.market;

    // 订阅 orderbook
    sdk.realtime.subscribeMarkets([market.upTokenId, market.downTokenId], {
      onOrderbook: (book: any) => {
        const now = Date.now();
        totalUpdates++;

        // 注意：WebSocket 返回的是 assetId，不是 tokenId
        const bookId = book.assetId || book.tokenId || book.asset_id;
        const isUp = bookId === market.upTokenId;
        const isDown = bookId === market.downTokenId;

        const askPrice = book.asks?.[0]?.price;
        const askSize = book.asks?.[0]?.size;
        const bidPrice = book.bids?.[0]?.price;
        const bidSize = book.bids?.[0]?.size;

        if (isUp) {
          if (askPrice !== undefined) {
            data.up.ask = parseFloat(askPrice);
            data.up.askSize = parseFloat(askSize) || 0;
          }
          if (bidPrice !== undefined) {
            data.up.bid = parseFloat(bidPrice);
            data.up.bidSize = parseFloat(bidSize) || 0;
          }
          data.up.lastUpdate = now;
          data.updateCount++;
        } else if (isDown) {
          if (askPrice !== undefined) {
            data.down.ask = parseFloat(askPrice);
            data.down.askSize = parseFloat(askSize) || 0;
          }
          if (bidPrice !== undefined) {
            data.down.bid = parseFloat(bidPrice);
            data.down.bidSize = parseFloat(bidSize) || 0;
          }
          data.down.lastUpdate = now;
          data.updateCount++;
        }
      },
    });

    console.log(`已订阅 ${coin}`);
  }

  console.log('\n开始实时监控 (Ctrl+C 退出)...\n');

  // 高频渲染 - 每 100ms 更新一次显示
  setInterval(render, 100);
}

// 优雅退出
process.on('SIGINT', () => {
  console.log('\n\n退出...');
  process.exit(0);
});

main().catch(console.error);
