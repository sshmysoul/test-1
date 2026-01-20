/**
 * 验证 mid-price 计算
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  console.log('=== 验证 Mid-Price 计算 ===\n');

  const sdk = new PolymarketSDK();

  const markets = await sdk.dipArb.scanUpcomingMarkets({
    coin: 'BTC',
    duration: '15m',
    minMinutesUntilEnd: 3,
    maxMinutesUntilEnd: 30,
    limit: 1,
  });

  if (markets.length === 0) {
    console.log('没有活跃市场');
    process.exit(1);
  }

  const market = markets[0];
  console.log('市场:', market.slug, '\n');

  // REST API 价格
  const fullMarket = await sdk.markets.getMarket(market.conditionId);
  const upToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'up');
  const downToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'down');
  console.log('REST API 价格 (参考):');
  console.log(`  UP:   $${upToken?.price.toFixed(3)}`);
  console.log(`  DOWN: $${downToken?.price.toFixed(3)}`);
  console.log(`  Sum:  $${((upToken?.price || 0) + (downToken?.price || 0)).toFixed(3)}\n`);

  // 连接 WebSocket
  sdk.connect();
  await new Promise(resolve => setTimeout(resolve, 2000));

  let upData = { ask: 0, bid: 0, mid: 0 };
  let downData = { ask: 0, bid: 0, mid: 0 };

  sdk.realtime.subscribeMarkets([market.upTokenId, market.downTokenId], {
    onOrderbook: (book: any) => {
      const ask = parseFloat(book.asks?.[0]?.price) || 0;
      const bid = parseFloat(book.bids?.[0]?.price) || 0;
      const mid = (ask + bid) / 2;

      if (book.tokenId === market.upTokenId) {
        upData = { ask, bid, mid };
      } else if (book.tokenId === market.downTokenId) {
        downData = { ask, bid, mid };
      }
    },
  });

  // 等待数据
  await new Promise(resolve => setTimeout(resolve, 3000));

  console.log('WebSocket Orderbook 数据:');
  console.log('UP Token:');
  console.log(`  Ask (卖价): $${upData.ask.toFixed(3)}`);
  console.log(`  Bid (买价): $${upData.bid.toFixed(3)}`);
  console.log(`  Mid (中价): $${upData.mid.toFixed(3)}`);
  console.log('');
  console.log('DOWN Token:');
  console.log(`  Ask (卖价): $${downData.ask.toFixed(3)}`);
  console.log(`  Bid (买价): $${downData.bid.toFixed(3)}`);
  console.log(`  Mid (中价): $${downData.mid.toFixed(3)}`);
  console.log('');

  // 比较
  console.log('=== 价格比较 ===');
  console.log(`                UP       DOWN     Sum`);
  console.log(`REST API:       $${(upToken?.price || 0).toFixed(3)}   $${(downToken?.price || 0).toFixed(3)}   $${((upToken?.price || 0) + (downToken?.price || 0)).toFixed(3)}`);
  console.log(`WS Ask:         $${upData.ask.toFixed(3)}   $${downData.ask.toFixed(3)}   $${(upData.ask + downData.ask).toFixed(3)}`);
  console.log(`WS Mid (修复后): $${upData.mid.toFixed(3)}   $${downData.mid.toFixed(3)}   $${(upData.mid + downData.mid).toFixed(3)}`);

  process.exit(0);
}

main().catch(console.error);
