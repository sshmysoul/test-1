/**
 * Debug: 检查市场扫描结果
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  console.log('=== 市场扫描调试 ===\n');
  console.log('当前时间:', new Date().toLocaleString());
  console.log('');

  const sdk = new PolymarketSDK();

  for (const coin of ['BTC', 'ETH', 'SOL', 'XRP'] as const) {
    console.log(`\n=== ${coin} ===`);

    // 宽松扫描
    const markets = await sdk.dipArb.scanUpcomingMarkets({
      coin,
      duration: '15m',
      minMinutesUntilEnd: 0,  // 任何还没结束的
      maxMinutesUntilEnd: 60, // 1小时内
      limit: 3,
    });

    if (markets.length === 0) {
      console.log('没有找到市场');
    } else {
      for (const m of markets) {
        const now = Date.now();
        const endMs = m.endTime.getTime();
        const minutesLeft = (endMs - now) / 60000;

        console.log(`  ${m.slug}`);
        console.log(`    结束时间: ${m.endTime.toLocaleString()}`);
        console.log(`    剩余时间: ${minutesLeft.toFixed(1)} 分钟`);
      }
    }
  }

  process.exit(0);
}

main().catch(console.error);
