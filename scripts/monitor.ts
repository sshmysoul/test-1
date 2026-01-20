/**
 * 毫秒级实时 Bid/Ask 监控
 * 支持 BTC/ETH/SOL/XRP 四个币种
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
  updates: number;
}

const coins: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];
const data: Map<Coin, CoinData> = new Map();

const newPriceData = (): PriceData => ({ ask: 0, askSize: 0, bid: 0, bidSize: 0, lastUpdate: 0 });

coins.forEach(c => data.set(c, { market: null, up: newPriceData(), down: newPriceData(), endTime: null, updates: 0 }));

let totalUpdates = 0;
let startTime = Date.now();

function formatTime(ms: number): string {
  if (ms < 0) return '--:--';
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function render() {
  const now = Date.now();
  const elapsed = ((now - startTime) / 1000).toFixed(0);
  const ups = totalUpdates > 0 ? (totalUpdates / parseFloat(elapsed)).toFixed(1) : '0';

  // ANSI: 清屏并移到顶部
  process.stdout.write('\x1b[2J\x1b[H');

  console.log('╔════════════════════════════════════════════════════════════════════════════════╗');
  console.log('║           Polymarket 15M Bid/Ask 实时监控 (毫秒级)                             ║');
  console.log(`║ ${new Date().toISOString()} │ Updates: ${totalUpdates} │ ${ups}/s              ║`);
  console.log('╠════════════════════════════════════════════════════════════════════════════════╣');
  console.log('║ Coin │     UP Token              │     DOWN Token            │ Buy$  │ Profit ║');
  console.log('║      │ Ask   [Size] Bid          │ Ask   [Size] Bid          │       │        ║');
  console.log('╠══════╪═══════════════════════════╪═══════════════════════════╪═══════╪════════╣');

  for (const coin of coins) {
    const d = data.get(coin)!;

    if (!d.market) {
      console.log(`║ ${coin.padEnd(4)} │ No market                                                              ║`);
      continue;
    }

    const buySum = d.up.ask + d.down.ask;
    const profit = buySum > 0 ? 1 - buySum : 0;
    const profitStr = buySum > 0 ? `${profit >= 0 ? '+' : ''}${(profit * 100).toFixed(1)}%` : 'N/A';

    const timeLeft = d.endTime ? formatTime(d.endTime.getTime() - now) : '--:--';

    // 延迟指示器
    const upAge = d.up.lastUpdate > 0 ? now - d.up.lastUpdate : 9999;
    const downAge = d.down.lastUpdate > 0 ? now - d.down.lastUpdate : 9999;
    const freshUp = upAge < 1000 ? '●' : upAge < 3000 ? '○' : '·';
    const freshDown = downAge < 1000 ? '●' : downAge < 3000 ? '○' : '·';

    const upStr = d.up.ask > 0
      ? `${d.up.ask.toFixed(2)} [${d.up.askSize.toFixed(0).padStart(4)}] ${d.up.bid.toFixed(2)} ${freshUp}`
      : '  --   [  --]   --  ';

    const downStr = d.down.ask > 0
      ? `${d.down.ask.toFixed(2)} [${d.down.askSize.toFixed(0).padStart(4)}] ${d.down.bid.toFixed(2)} ${freshDown}`
      : '  --   [  --]   --  ';

    const signal = profit > 0.03 ? '🟢' : profit > 0.01 ? '🟡' : profit > 0 ? '⚪' : '🔴';

    console.log(
      `║ ${coin.padEnd(4)} │ ${upStr.padEnd(25)} │ ${downStr.padEnd(25)} │ ${buySum > 0 ? buySum.toFixed(2) : ' -- '} │ ${profitStr.padStart(5)} ${signal}║`
    );
  }

  console.log('╠════════════════════════════════════════════════════════════════════════════════╣');
  console.log('║ ● 实时(<1s)  ○ 近期(<3s)  · 陈旧(>3s)                                         ║');
  console.log('║ Buy$ = UP_Ask + DOWN_Ask  │  Profit = $1.00 - Buy$                            ║');
  console.log('╚════════════════════════════════════════════════════════════════════════════════╝');
}

async function main() {
  console.log('初始化 SDK...');
  const sdk = new PolymarketSDK();

  // 扫描市场
  console.log('扫描市场...\n');

  for (const coin of coins) {
    try {
      const markets = await sdk.dipArb.scanUpcomingMarkets({
        coin,
        duration: '15m',
        minMinutesUntilEnd: 1,
        maxMinutesUntilEnd: 15,
        limit: 1,
      });

      if (markets.length > 0) {
        const m = markets[0];
        const d = data.get(coin)!;
        d.market = m;
        d.endTime = m.endTime;
        console.log(`${coin}: ${m.slug}`);
      } else {
        console.log(`${coin}: 没有市场`);
      }
    } catch (e) {
      console.log(`${coin}: 错误 ${e}`);
    }
  }

  // 连接 WebSocket
  console.log('\n连接 WebSocket...');
  sdk.connect();
  await new Promise(r => setTimeout(r, 2000));
  console.log('已连接\n');

  // 收集所有 token IDs
  const allTokenIds: string[] = [];
  const tokenToCoin = new Map<string, { coin: Coin; isUp: boolean }>();

  for (const coin of coins) {
    const d = data.get(coin)!;
    if (!d.market) continue;
    allTokenIds.push(d.market.upTokenId, d.market.downTokenId);
    tokenToCoin.set(d.market.upTokenId, { coin, isUp: true });
    tokenToCoin.set(d.market.downTokenId, { coin, isUp: false });
    console.log(`准备订阅 ${coin}`);
  }

  // 单一订阅所有 tokens
  sdk.realtime.subscribeMarkets(allTokenIds, {
    onOrderbook: (book: any) => {
      const now = Date.now();
      totalUpdates++;

      const id = book.assetId || book.tokenId;
      const match = tokenToCoin.get(id);
      if (!match) return;

      const d = data.get(match.coin)!;

      if (match.isUp) {
        if (book.asks?.[0]) {
          d.up.ask = parseFloat(book.asks[0].price);
          d.up.askSize = parseFloat(book.asks[0].size);
        }
        if (book.bids?.[0]) {
          d.up.bid = parseFloat(book.bids[0].price);
          d.up.bidSize = parseFloat(book.bids[0].size);
        }
        d.up.lastUpdate = now;
        d.updates++;
      } else {
        if (book.asks?.[0]) {
          d.down.ask = parseFloat(book.asks[0].price);
          d.down.askSize = parseFloat(book.asks[0].size);
        }
        if (book.bids?.[0]) {
          d.down.bid = parseFloat(book.bids[0].price);
          d.down.bidSize = parseFloat(book.bids[0].size);
        }
        d.down.lastUpdate = now;
        d.updates++;
      }
    },
  });

  console.log(`已订阅 ${allTokenIds.length} 个 tokens`);

  startTime = Date.now();
  console.log('\n启动实时监控...\n');

  // 50ms 渲染一次 = 20 FPS
  setInterval(render, 50);
}

process.on('SIGINT', () => {
  console.log('\n\n退出');
  process.exit(0);
});

main().catch(console.error);
