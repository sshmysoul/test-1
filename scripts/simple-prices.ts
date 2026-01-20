/**
 * 简单价格检查 - 一次性输出
 */
import { PolymarketSDK } from '../src/index.js';

async function main() {
  console.log('=== Polymarket 15M 价格检查 ===\n');

  const sdk = new PolymarketSDK();
  const coins = ['BTC', 'ETH', 'SOL', 'XRP'] as const;

  console.log('Coin     UP       DOWN     Sum      Profit   End Time');
  console.log('─'.repeat(60));

  for (const coin of coins) {
    try {
      const markets = await sdk.dipArb.scanUpcomingMarkets({
        coin,
        duration: '15m',
        minMinutesUntilEnd: 3,
        maxMinutesUntilEnd: 30,
        limit: 1,
      });

      if (markets.length === 0) {
        console.log(`${coin.padEnd(8)} No active market`);
        continue;
      }

      const market = markets[0];
      const fullMarket = await sdk.markets.getMarket(market.conditionId);

      const upToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'up');
      const downToken = fullMarket.tokens.find(t => t.outcome.toLowerCase() === 'down');

      if (!upToken || !downToken) {
        console.log(`${coin.padEnd(8)} Token mapping error`);
        continue;
      }

      const sum = upToken.price + downToken.price;
      const profit = 1 - sum;
      const profitStr = profit >= 0 ? `+${(profit * 100).toFixed(2)}%` : `${(profit * 100).toFixed(2)}%`;

      const endTime = market.endTime.toLocaleTimeString();

      console.log(
        `${coin.padEnd(8)} $${upToken.price.toFixed(3).padStart(6)}  $${downToken.price.toFixed(3).padStart(6)}  $${sum.toFixed(3).padStart(5)}  ${profitStr.padStart(7)}   ${endTime}`
      );
    } catch (error) {
      console.log(`${coin.padEnd(8)} Error: ${error}`);
    }
  }

  console.log('\n完成');
  process.exit(0);
}

main().catch(console.error);
