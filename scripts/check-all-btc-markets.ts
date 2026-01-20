/**
 * 检查所有 BTC 15m 市场
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  const sdk = new PolymarketSDK();

  console.log('=== 检查所有 BTC 15m 市场 ===\n');
  console.log('当前时间:', new Date().toLocaleString());
  console.log('');

  // 获取所有 BTC 15m 市场（包括即将结束的）
  const markets = await sdk.dipArb.scanUpcomingMarkets({
    coin: 'BTC',
    duration: '15m',
    minMinutesUntilEnd: 0,  // 包括快结束的
    maxMinutesUntilEnd: 60, // 未来 60 分钟
    limit: 10,
  });

  console.log(`找到 ${markets.length} 个市场:\n`);

  for (const market of markets) {
    // 解析时间戳
    const timestampMatch = market.slug.match(/(\d+)$/);
    const timestamp = timestampMatch ? parseInt(timestampMatch[1]) : 0;
    const marketTime = new Date(timestamp * 1000);

    console.log(`市场: ${market.slug}`);
    console.log(`  结束时间: ${market.endTime.toLocaleString()}`);
    console.log(`  时间戳: ${timestamp} = ${marketTime.toLocaleString()}`);

    // 获取价格
    const fullMarket = await sdk.markets.getMarket(market.conditionId);
    const upToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'up');
    const downToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'down');

    if (upToken && downToken) {
      console.log(`  UP:   $${upToken.price.toFixed(3)}`);
      console.log(`  DOWN: $${downToken.price.toFixed(3)}`);
      console.log(`  Sum:  $${(upToken.price + downToken.price).toFixed(3)}`);
    }

    // 检查是否是当前活跃市场
    const now = Date.now();
    const endTime = market.endTime.getTime();
    const minutesLeft = (endTime - now) / 60000;
    console.log(`  剩余: ${minutesLeft.toFixed(1)} 分钟`);
    console.log('');
  }

  // 直接从 Gamma API 获取
  console.log('=== 从 Gamma API 直接获取 ===\n');
  const gammaMarkets = await sdk.gammaApi.getMarkets({
    closed: false,
    active: true,
    limit: 50,
  });

  const btc15mMarkets = gammaMarkets.filter(m =>
    m.slug?.toLowerCase().includes('btc') &&
    m.slug?.includes('-15m-')
  );

  console.log(`Gamma API 找到 ${btc15mMarkets.length} 个 BTC 15m 市场:`);
  btc15mMarkets.forEach(m => {
    console.log(`  ${m.slug}`);
    console.log(`    Question: ${m.question}`);
    console.log(`    End: ${m.endDate}`);
  });

  process.exit(0);
}

main().catch(console.error);
