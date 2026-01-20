/**
 * 调试 WebSocket 数据格式
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  console.log('=== WebSocket 调试 ===\n');

  const sdk = new PolymarketSDK();

  // 获取 BTC 市场
  const markets = await sdk.dipArb.scanUpcomingMarkets({
    coin: 'BTC',
    duration: '15m',
    minMinutesUntilEnd: 2,
    maxMinutesUntilEnd: 30,
    limit: 1,
  });

  if (markets.length === 0) {
    console.log('没有市场');
    process.exit(1);
  }

  const market = markets[0];
  console.log('市场:', market.slug);
  console.log('UP Token:', market.upTokenId);
  console.log('DOWN Token:', market.downTokenId);

  // 连接
  console.log('\n连接 WebSocket...');
  sdk.connect();

  await new Promise(resolve => setTimeout(resolve, 3000));
  console.log('已连接\n');

  let count = 0;

  // 订阅
  sdk.realtime.subscribeMarkets([market.upTokenId, market.downTokenId], {
    onOrderbook: (book: any) => {
      count++;
      if (count <= 10) {
        console.log(`\n--- Message #${count} ---`);
        console.log('book.assetId:', book.assetId);
        console.log('book.tokenId:', book.tokenId);
        console.log('book.asset_id:', book.asset_id);
        console.log('book.market:', book.market);

        // 检查匹配
        const id = book.assetId || book.tokenId || book.asset_id;
        console.log('匹配 UP:', id === market.upTokenId);
        console.log('匹配 DOWN:', id === market.downTokenId);

        if (book.asks?.length > 0) {
          console.log('asks[0]:', book.asks[0]);
        }
        if (book.bids?.length > 0) {
          console.log('bids[0]:', book.bids[0]);
        }
      }

      if (count === 10) {
        console.log('\n收到 10 条消息，退出');
        process.exit(0);
      }
    },
  });

  console.log('已订阅，等待数据...');

  // 30秒超时
  setTimeout(() => {
    console.log(`\n超时，共收到 ${count} 条消息`);
    process.exit(0);
  }, 30000);
}

main().catch(console.error);
