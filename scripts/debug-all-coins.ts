/**
 * Debug: 检查所有币种的 token ID 和订阅状态
 */
import { PolymarketSDK } from '../src/index.js';

type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';
const coins: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];

async function main() {
  console.log('=== 所有币种 Token ID 调试 ===\n');

  const sdk = new PolymarketSDK();

  // 获取所有市场
  const allMarkets: { coin: Coin; upTokenId: string; downTokenId: string; slug: string }[] = [];

  for (const coin of coins) {
    const markets = await sdk.dipArb.scanUpcomingMarkets({
      coin,
      duration: '15m',
      minMinutesUntilEnd: 2,
      maxMinutesUntilEnd: 30,
      limit: 1,
    });

    if (markets.length > 0) {
      const m = markets[0];
      allMarkets.push({
        coin,
        upTokenId: m.upTokenId,
        downTokenId: m.downTokenId,
        slug: m.slug,
      });
      console.log(`${coin}:`);
      console.log(`  slug: ${m.slug}`);
      console.log(`  UP:   ${m.upTokenId}`);
      console.log(`  DOWN: ${m.downTokenId}\n`);
    } else {
      console.log(`${coin}: No market\n`);
    }
  }

  // 连接
  console.log('连接 WebSocket...');
  sdk.connect();
  await new Promise(r => setTimeout(r, 3000));
  console.log('已连接\n');

  // 收集所有 token IDs
  const allTokenIds: string[] = [];
  for (const m of allMarkets) {
    allTokenIds.push(m.upTokenId, m.downTokenId);
  }

  console.log(`总共 ${allTokenIds.length} 个 token IDs\n`);

  // 单一订阅，看看哪些能收到数据
  const received = new Map<string, number>();
  allTokenIds.forEach(id => received.set(id, 0));

  sdk.realtime.subscribeMarkets(allTokenIds, {
    onOrderbook: (book: any) => {
      const id = book.assetId || book.tokenId || book.asset_id;
      if (id && received.has(id)) {
        received.set(id, (received.get(id) || 0) + 1);
      }

      // 打印前5条消息的详细信息
      const total = Array.from(received.values()).reduce((a, b) => a + b, 0);
      if (total <= 5) {
        console.log(`Message #${total}:`);
        console.log(`  assetId: ${book.assetId}`);
        console.log(`  tokenId: ${book.tokenId}`);

        // 查找是哪个币种
        for (const m of allMarkets) {
          if (id === m.upTokenId) {
            console.log(`  => ${m.coin} UP`);
            break;
          }
          if (id === m.downTokenId) {
            console.log(`  => ${m.coin} DOWN`);
            break;
          }
        }
        console.log('');
      }
    },
  });

  console.log('已订阅，等待 15 秒...\n');

  await new Promise(r => setTimeout(r, 15000));

  // 输出统计
  console.log('\n=== 接收统计 ===');
  for (const m of allMarkets) {
    const upCount = received.get(m.upTokenId) || 0;
    const downCount = received.get(m.downTokenId) || 0;
    console.log(`${m.coin}: UP=${upCount}, DOWN=${downCount}`);
  }

  process.exit(0);
}

main().catch(console.error);
