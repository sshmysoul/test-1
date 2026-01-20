/**
 * 调试 orderbook 数据
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  const sdk = new PolymarketSDK();

  console.log('=== Debug BTC 15m Market Orderbook ===\n');

  // 1. 扫描市场
  const markets = await sdk.dipArb.scanUpcomingMarkets({
    coin: 'BTC',
    duration: '15m',
    minMinutesUntilEnd: 1,
    maxMinutesUntilEnd: 20,
    limit: 1,
  });

  if (markets.length === 0) {
    console.log('No market found');
    return;
  }

  const market = markets[0];
  console.log('Market slug:', market.slug);
  console.log('Condition ID:', market.conditionId);
  console.log('UP Token ID:', market.upTokenId);
  console.log('DOWN Token ID:', market.downTokenId);
  console.log('');

  // 2. 获取完整市场信息
  const fullMarket = await sdk.markets.getMarket(market.conditionId);
  console.log('=== Full Market Info ===');
  console.log('Question:', fullMarket.question);
  console.log('Outcomes:', fullMarket.outcomes);
  console.log('Tokens:');
  fullMarket.tokens.forEach((t, i) => {
    console.log(`  [${i}] outcome="${t.outcome}" tokenId=${t.tokenId.slice(0, 20)}... price=${t.price}`);
  });
  console.log('');

  // 3. 获取原始 orderbook
  console.log('=== Raw Orderbook from CLOB ===');
  const orderbook = await sdk.tradingService.getOrderbook(market.conditionId);
  console.log('Type:', typeof orderbook);
  console.log('Keys:', Object.keys(orderbook));

  // 打印 asks 和 bids
  if (orderbook.asks) {
    console.log('\nAsks (卖单):');
    orderbook.asks.slice(0, 5).forEach((ask: any, i: number) => {
      console.log(`  [${i}] price=${ask.price} size=${ask.size}`);
    });
  }
  if (orderbook.bids) {
    console.log('\nBids (买单):');
    orderbook.bids.slice(0, 5).forEach((bid: any, i: number) => {
      console.log(`  [${i}] price=${bid.price} size=${bid.size}`);
    });
  }

  // 4. 获取处理后的 orderbook
  console.log('\n=== Processed Orderbook ===');
  const processed = await sdk.markets.getProcessedOrderbook(market.conditionId);
  console.log('YES (mapped to UP?):');
  console.log('  bid:', processed.yes.bid, 'ask:', processed.yes.ask);
  console.log('NO (mapped to DOWN?):');
  console.log('  bid:', processed.no.bid, 'ask:', processed.no.ask);
  console.log('');
  console.log('Summary:');
  console.log('  askSum:', processed.summary.askSum);
  console.log('  bidSum:', processed.summary.bidSum);
  console.log('  longArbProfit:', processed.summary.longArbProfit);

  // 5. 检查 token 映射
  console.log('\n=== Token Mapping Check ===');
  const upToken = fullMarket.tokens.find(t =>
    t.outcome.toLowerCase() === 'up' || t.outcome.toLowerCase() === 'yes'
  );
  const downToken = fullMarket.tokens.find(t =>
    t.outcome.toLowerCase() === 'down' || t.outcome.toLowerCase() === 'no'
  );
  console.log('upToken found:', upToken?.outcome, upToken?.tokenId?.slice(0, 20));
  console.log('downToken found:', downToken?.outcome, downToken?.tokenId?.slice(0, 20));

  process.exit(0);
}

main().catch(console.error);
