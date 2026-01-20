/**
 * 测试实时价格获取
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  const sdk = new PolymarketSDK();

  console.log('Scanning all 15m crypto markets...\n');

  const coins = ['BTC', 'ETH', 'SOL', 'XRP'] as const;

  for (const coin of coins) {
    try {
      const markets = await sdk.dipArb.scanUpcomingMarkets({
        coin,
        duration: '15m',
        minMinutesUntilEnd: 1,
        maxMinutesUntilEnd: 20,
        limit: 1,
      });

      if (markets.length === 0) {
        console.log(`${coin}: No active market`);
        continue;
      }

      const market = markets[0];

      // 获取 orderbook
      const orderbook = await sdk.markets.getProcessedOrderbook(market.conditionId);

      const upAsk = orderbook.yes.ask;
      const downAsk = orderbook.no.ask;
      const sum = upAsk + downAsk;
      const profit = 1 - sum;

      console.log(`${coin}:`);
      console.log(`  Market: ${market.slug}`);
      console.log(`  UP ask:   $${upAsk.toFixed(3)}`);
      console.log(`  DOWN ask: $${downAsk.toFixed(3)}`);
      console.log(`  Sum:      $${sum.toFixed(3)}`);
      console.log(`  Profit:   ${(profit * 100).toFixed(2)}%`);
      console.log(`  End:      ${market.endTime.toLocaleTimeString()}`);
      console.log('');
    } catch (error) {
      console.log(`${coin}: Error - ${error}`);
    }
  }

  process.exit(0);
}

main().catch(console.error);
