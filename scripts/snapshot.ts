/**
 * 一次性快照 - 等待数据后输出结果
 */
import { PolymarketSDK } from '../src/index.js';
import type { DipArbMarketConfig } from '../src/services/dip-arb-types.js';

type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';

interface PriceData {
  ask: number;
  askSize: number;
  bid: number;
  bidSize: number;
}

interface CoinData {
  market: DipArbMarketConfig | null;
  up: PriceData;
  down: PriceData;
  updates: number;
}

const coins: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];
const data: Map<Coin, CoinData> = new Map();

coins.forEach(c => data.set(c, {
  market: null,
  up: { ask: 0, askSize: 0, bid: 0, bidSize: 0 },
  down: { ask: 0, askSize: 0, bid: 0, bidSize: 0 },
  updates: 0
}));

async function main() {
  console.log('=== Polymarket 15M Bid/Ask 快照 ===\n');

  const sdk = new PolymarketSDK();

  // 扫描
  for (const coin of coins) {
    const markets = await sdk.dipArb.scanUpcomingMarkets({
      coin, duration: '15m', minMinutesUntilEnd: 1, maxMinutesUntilEnd: 15, limit: 1,
    });

    if (markets.length > 0) {
      data.get(coin)!.market = markets[0];
      console.log(`${coin}: ${markets[0].slug}`);
    } else {
      console.log(`${coin}: No market`);
    }
  }

  // 连接
  console.log('\n连接 WebSocket...');
  sdk.connect();
  await new Promise(r => setTimeout(r, 2000));

  // 收集所有 token IDs
  const allTokenIds: string[] = [];
  const tokenToCoin = new Map<string, { coin: Coin; isUp: boolean }>();

  for (const coin of coins) {
    const d = data.get(coin)!;
    if (!d.market) continue;
    allTokenIds.push(d.market.upTokenId, d.market.downTokenId);
    tokenToCoin.set(d.market.upTokenId, { coin, isUp: true });
    tokenToCoin.set(d.market.downTokenId, { coin, isUp: false });
  }

  // 单一订阅所有 tokens
  sdk.realtime.subscribeMarkets(allTokenIds, {
    onOrderbook: (book: any) => {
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
        d.updates++;
      }
    },
  });

  // 等待数据
  console.log('等待数据 (10秒)...\n');
  await new Promise(r => setTimeout(r, 10000));

  // 输出
  console.log('Coin │    UP Ask [Size]  Bid    │   DOWN Ask [Size]  Bid   │ BuySum │ Profit │ #');
  console.log('─────┼──────────────────────────┼──────────────────────────┼────────┼────────┼───');

  for (const coin of coins) {
    const d = data.get(coin)!;
    if (!d.market) {
      console.log(`${coin.padEnd(4)} │ No market`);
      continue;
    }

    const buySum = d.up.ask + d.down.ask;
    const profit = buySum > 0 ? ((1 - buySum) * 100).toFixed(2) + '%' : 'N/A';

    const upStr = d.up.ask > 0
      ? `${d.up.ask.toFixed(2)} [${d.up.askSize.toFixed(0).padStart(4)}] ${d.up.bid.toFixed(2)}`
      : '  --  [ -- ]  -- ';

    const downStr = d.down.ask > 0
      ? `${d.down.ask.toFixed(2)} [${d.down.askSize.toFixed(0).padStart(4)}] ${d.down.bid.toFixed(2)}`
      : '  --  [ -- ]  -- ';

    console.log(
      `${coin.padEnd(4)} │ ${upStr.padEnd(24)} │ ${downStr.padEnd(24)} │ ${buySum > 0 ? '$' + buySum.toFixed(2) : ' N/A '} │ ${profit.padStart(6)} │ ${d.updates}`
    );
  }

  console.log('\n说明: Ask=卖价 Bid=买价 [Size]=订单量 BuySum=买入总成本');

  process.exit(0);
}

main().catch(console.error);
