/**
 * 调试 WebSocket orderbook 数据格式
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  console.log('=== 调试 WebSocket Orderbook 数据 ===\n');

  const sdk = new PolymarketSDK();

  // 获取 BTC 市场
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
  console.log('市场:', market.slug);
  console.log('UP Token ID:', market.upTokenId);
  console.log('DOWN Token ID:', market.downTokenId);
  console.log('');

  // 获取初始价格
  const fullMarket = await sdk.markets.getMarket(market.conditionId);
  const upToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'up');
  const downToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'down');
  console.log('REST API 初始价格:');
  console.log('  UP:', upToken?.price, 'tokenId:', upToken?.tokenId?.slice(0, 30) + '...');
  console.log('  DOWN:', downToken?.price, 'tokenId:', downToken?.tokenId?.slice(0, 30) + '...');
  console.log('');

  // 连接 WebSocket
  console.log('连接 WebSocket...');
  sdk.connect();
  await new Promise(resolve => setTimeout(resolve, 2000));
  console.log('已连接\n');

  let messageCount = 0;

  // 订阅 orderbook
  console.log('订阅 orderbook，打印前 20 条消息...\n');

  sdk.realtime.subscribeMarkets([market.upTokenId, market.downTokenId], {
    onOrderbook: (book: any) => {
      messageCount++;
      if (messageCount > 20) return;

      console.log(`--- Message #${messageCount} ---`);
      console.log('book.tokenId:', book.tokenId);
      console.log('book.asset_id:', book.asset_id);
      console.log('book.market:', book.market);

      // 检查是 UP 还是 DOWN
      const isUp = book.tokenId === market.upTokenId ||
                   book.asset_id === market.upTokenId ||
                   book.tokenId === upToken?.tokenId ||
                   book.asset_id === upToken?.tokenId;
      const isDown = book.tokenId === market.downTokenId ||
                     book.asset_id === market.downTokenId ||
                     book.tokenId === downToken?.tokenId ||
                     book.asset_id === downToken?.tokenId;

      console.log('isUp:', isUp, 'isDown:', isDown);

      // 打印 asks
      if (book.asks && book.asks.length > 0) {
        console.log('asks[0]:', JSON.stringify(book.asks[0]));
        console.log('asks[0].price type:', typeof book.asks[0].price);
      } else {
        console.log('asks: empty or undefined');
      }

      // 打印 bids
      if (book.bids && book.bids.length > 0) {
        console.log('bids[0]:', JSON.stringify(book.bids[0]));
      }

      console.log('');
    },
  });

  // 等待 15 秒收集数据
  await new Promise(resolve => setTimeout(resolve, 15000));

  console.log(`\n收到 ${messageCount} 条消息`);
  process.exit(0);
}

main().catch(console.error);
