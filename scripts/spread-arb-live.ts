#!/usr/bin/env npx tsx
/**
 * 实盘版 15 分钟双边套利执行器
 *
 * 功能：
 * - 扫描 BTC/ETH/SOL/XRP 15m 市场，订阅毫秒级盘口
 * - 当 UP + DOWN 的真实成本 < entrySumCap（默认 $0.99）且锁定收益>=minProfit 时
 *   自动同时买入两边（FOK 市价单），并在结算前 1 分钟强制卖出
 * - 通过 maxExposure、maxPerTrade 等参数限制风险，默认干跑，可加 --live 真上单
 *
 * 用法：
 *   # 纯监控（默认）
 *   pnpm exec tsx scripts/spread-arb-live.ts
 *
 *   # 指定币种&下单规模
 *   pnpm exec tsx scripts/spread-arb-live.ts --coins=BTC,ETH --size=30
 *
 *   # 真正下单（运行时输入私钥或通过 --key / POLY_PRIVKEY 提供）
 *   pnpm exec tsx scripts/spread-arb-live.ts --live --key=0xabc...
 */

import { PolymarketSDK } from '../src/index.js';
import type { DipArbMarketConfig } from '../src/services/dip-arb-types.js';
import { MIN_ORDER_VALUE_USDC } from '../src/services/trading-service.js';
import readline from 'node:readline';

type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';

interface Quote {
  ask: number;
  askSize: number;
  bid: number;
  bidSize: number;
  updatedAt: number;
}

interface MarketWatcher {
  coin: Coin;
  market: DipArbMarketConfig;
  up: Quote;
  down: Quote;
  lastSignal: number;
  evaluating: boolean;
}

interface SpreadPosition {
  slug: string;
  coin: Coin;
  market: DipArbMarketConfig;
  upAmount: number;
  downAmount: number;
  totalCost: number;
  shares: number;
  openedAt: number;
}

interface SpreadConfig {
  shareSize: number;
  minDepth: number;
  entrySumCap: number;
  minProfit: number;
  slippageBuffer: number;
  feeBuffer: number;
  signalCooldownMs: number;
  minMinutesLeft: number;
  exitMinutes: number;
  maxExposure: number;
  maxPerTrade: number;
  monitorOnly: boolean;
}

const args = process.argv.slice(2);
const monitorOnly = !args.includes('--live');

const getArgValue = (name: string): string | undefined =>
  args.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');

const selectedCoins: Coin[] = (() => {
  const value = getArgValue('coins');
  if (!value) return ['BTC', 'ETH', 'SOL', 'XRP'];
  return value
    .split(',')
    .map(c => c.trim().toUpperCase())
    .filter(c => ['BTC', 'ETH', 'SOL', 'XRP'].includes(c)) as Coin[];
})();

const shareSize = Number(getArgValue('size')) || 25;
const entryCap = Number(getArgValue('cap')) || 0.99;
const minProfit = Number(getArgValue('profit')) || 0.01;
const maxExposure = Number(getArgValue('max-exposure')) || 500;
const statusMode = (getArgValue('status') || 'summary').toLowerCase();
const statusVerbose = ['detail', 'verbose', 'full'].includes(statusMode);

const config: SpreadConfig = {
  shareSize,
  minDepth: Number(getArgValue('depth')) || 20,
  entrySumCap: entryCap,
  minProfit,
  slippageBuffer: Number(getArgValue('slippage')) || 0.005,
  feeBuffer: 0.012,
  signalCooldownMs: 60_000,
  minMinutesLeft: Number(getArgValue('min-left')) || 2,
  exitMinutes: Number(getArgValue('exit')) || 1,
  maxExposure,
  maxPerTrade: Number(getArgValue('max-trade')) || 250,
  monitorOnly,
};

const newQuote = (): Quote => ({
  ask: 0,
  askSize: 0,
  bid: 0,
  bidSize: 0,
  updatedAt: 0,
});

const watchersByCoin = new Map<Coin, MarketWatcher>();
const positions = new Map<string, SpreadPosition>();

// 统一订阅：用一个订阅管理所有市场，避免多订阅导致部分失效
let unifiedSubscription: { unsubscribe: () => void } | null = null;
const tokenToWatcher = new Map<string, MarketWatcher>();

function nowMinutesLeft(market: DipArbMarketConfig): number {
  return (market.endTime.getTime() - Date.now()) / 60000;
}

function estimateCost(upAsk: number, downAsk: number, cfg: SpreadConfig): number {
  if (upAsk <= 0 || downAsk <= 0) return Number.POSITIVE_INFINITY;
  const upCost = upAsk * (1 + cfg.slippageBuffer) + upAsk * cfg.feeBuffer;
  const downCost = downAsk * (1 + cfg.slippageBuffer) + downAsk * cfg.feeBuffer;
  return upCost + downCost;
}

function totalExposure(): number {
  let sum = 0;
  for (const pos of positions.values()) {
    sum += pos.totalCost;
  }
  return sum;
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════╗');
  console.log('║         Polymarket 15m Spread Arbitrage Engine       ║');
  console.log('╚══════════════════════════════════════════════════════╝');
  console.log(
    `Mode: ${config.monitorOnly ? 'Monitor' : 'LIVE'} | Coins: ${selectedCoins.join(', ')} | Shares/leg: ${config.shareSize} | Status: ${statusVerbose ? 'detail' : 'summary'}`
  );

  let privateKey = process.env.POLY_PRIVKEY || getArgValue('key');
  if (!config.monitorOnly && !privateKey) {
    privateKey = await promptForPrivateKey();
  }

  const sdk = new PolymarketSDK({
    privateKey: config.monitorOnly ? undefined : privateKey,
  });

  if (config.monitorOnly) {
    sdk.connect();
    try {
      await sdk.waitForConnection(10_000);
    } catch (error) {
      console.warn('⚠️ WebSocket 连接超时，将继续尝试：', error instanceof Error ? error.message : error);
    }
  } else {
    await sdk.start();
    console.log(`钱包地址: ${sdk.tradingService.getAddress()}`);
    await verifyTradingReadiness(sdk);
  }

  await refreshMarkets(sdk);
  setInterval(() => refreshMarkets(sdk), 3 * 60 * 1000);
  setInterval(() => enforceExits(sdk), 15_000);
  const statusTimer = setInterval(() => logStatus(), 30_000);

  console.log('\n执行中... Ctrl+C 可退出\n');

  process.on('SIGINT', () => {
    console.log('\n收到中断信号，退出中...');
    clearInterval(statusTimer);
    cleanup(sdk).finally(() => process.exit(0));
  });
}

async function refreshMarkets(sdk: PolymarketSDK) {
  let needsResubscribe = false;

  // 第一步：检查每个币种是否需要更新市场
  for (const coin of selectedCoins) {
    const watcher = watchersByCoin.get(coin);
    const minutesLeft = watcher ? nowMinutesLeft(watcher.market) : -1;

    if (watcher && minutesLeft > config.minMinutesLeft + 1) {
      continue; // 仍可交易，无需更新
    }

    // 需要更新这个币种的市场
    if (watcher) {
      // 清理旧的 token 映射
      tokenToWatcher.delete(watcher.market.upTokenId);
      tokenToWatcher.delete(watcher.market.downTokenId);
      watchersByCoin.delete(coin);
      console.log(`[${coin}] 市场即将结束，重新选择`);
    }

    try {
      const markets = await sdk.dipArb.scanUpcomingMarkets({
        coin,
        duration: '15m',
        minMinutesUntilEnd: 5,
        maxMinutesUntilEnd: 60,
        limit: 3,
      });

      const next = markets.find(m => !positions.has(m.slug));
      if (!next) {
        console.log(`[${coin}] 没有合适市场`);
        continue;
      }

      const watcherEntry: MarketWatcher = {
        coin,
        market: next,
        up: newQuote(),
        down: newQuote(),
        lastSignal: 0,
        evaluating: false,
      };
      watchersByCoin.set(coin, watcherEntry);

      // 建立 token -> watcher 映射
      tokenToWatcher.set(next.upTokenId, watcherEntry);
      tokenToWatcher.set(next.downTokenId, watcherEntry);

      needsResubscribe = true;
      console.log(`[${coin}] 监控市场: ${next.slug}`);
    } catch (error) {
      console.error(`[${coin}] 扫描失败: ${error instanceof Error ? error.message : error}`);
    }
  }

  // 第二步：如果有任何市场变化，重新创建统一订阅
  if (needsResubscribe || !unifiedSubscription) {
    // 取消旧订阅
    if (unifiedSubscription) {
      unifiedSubscription.unsubscribe();
      unifiedSubscription = null;
    }

    // 收集所有活跃的 token IDs
    const allTokenIds: string[] = [];
    for (const watcher of watchersByCoin.values()) {
      allTokenIds.push(watcher.market.upTokenId, watcher.market.downTokenId);
    }

    if (allTokenIds.length > 0) {
      // 创建单一统一订阅
      unifiedSubscription = sdk.realtime.subscribeMarkets(allTokenIds, {
        onOrderbook: (book: any) => {
          const watcher = tokenToWatcher.get(book.assetId);
          if (watcher) {
            handleOrderbook(watcher, book, sdk);
          }
        },
      });
      console.log(`[订阅] 统一订阅 ${allTokenIds.length} 个 tokens (${watchersByCoin.size} 个市场)`);
    }
  }
}

async function handleOrderbook(watcher: MarketWatcher, book: any, sdk: PolymarketSDK) {
  const quote = book.assetId === watcher.market.upTokenId ? watcher.up : watcher.down;
  if (book.asks?.[0]) {
    quote.ask = parseFloat(book.asks[0].price);
    quote.askSize = parseFloat(book.asks[0].size);
  }
  if (book.bids?.[0]) {
    quote.bid = parseFloat(book.bids[0].price);
    quote.bidSize = parseFloat(book.bids[0].size);
  }
  quote.updatedAt = Date.now();

  // 避免过于频繁地重复检查
  if (!watcher.evaluating) {
    watcher.evaluating = true;
    evaluateOpportunity(watcher, sdk)
      .catch(err => console.error(`[${watcher.coin}] 评估失败:`, err))
      .finally(() => {
        watcher.evaluating = false;
      });
  }
}

async function evaluateOpportunity(watcher: MarketWatcher, sdk: PolymarketSDK) {
  if (positions.has(watcher.market.slug)) return;

  const minutesLeft = nowMinutesLeft(watcher.market);
  if (minutesLeft < config.minMinutesLeft) return;

  if (Date.now() - watcher.lastSignal < config.signalCooldownMs) return;
  if (watcher.up.ask === 0 || watcher.down.ask === 0) return;
  if (watcher.up.askSize < config.minDepth || watcher.down.askSize < config.minDepth) return;

  const estimatedCost = estimateCost(watcher.up.ask, watcher.down.ask, config);
  const lockedProfit = 1 - estimatedCost;

  if (lockedProfit < config.minProfit) return;
  if (estimatedCost > config.entrySumCap) return;

  const totalNotional = estimatedCost * config.shareSize;
  if (totalNotional < MIN_ORDER_VALUE_USDC) return;
  if (totalNotional > config.maxPerTrade) return;

  if (totalExposure() + totalNotional > config.maxExposure) {
    console.log(`[${watcher.coin}] 已达到 maxExposure，跳过`);
    return;
  }

  watcher.lastSignal = Date.now();
  await executeSpreadTrade(watcher, sdk, estimatedCost, totalNotional, lockedProfit);
}

async function executeSpreadTrade(
  watcher: MarketWatcher,
  sdk: PolymarketSDK,
  perShareCost: number,
  notional: number,
  lockedProfit: number,
) {
  const shares = config.shareSize;
  const upAmount = shares * watcher.up.ask * (1 + config.slippageBuffer);
  const downAmount = shares * watcher.down.ask * (1 + config.slippageBuffer);

  console.log(
    `[${watcher.coin}] 触发 Spread 机会：成本=${perShareCost.toFixed(4)} 锁定收益=${(lockedProfit * 100).toFixed(2)}% (minutes left ${nowMinutesLeft(watcher.market).toFixed(1)})`
  );

  if (config.monitorOnly) {
    positions.set(watcher.market.slug, {
      slug: watcher.market.slug,
      coin: watcher.coin,
      market: watcher.market,
      upAmount,
      downAmount,
      totalCost: notional,
      shares,
      openedAt: Date.now(),
    });
    console.log(`[${watcher.coin}] [SIM] 记录虚拟持仓，总成本 $${notional.toFixed(2)}`);
    return;
  }

  const trading = sdk.tradingService;
  const buyUp = await trading.createMarketOrder({
    tokenId: watcher.market.upTokenId,
    side: 'BUY',
    amount: upAmount,
    orderType: 'FOK',
  });

  if (!buyUp.success) {
    console.log(`[${watcher.coin}] 买入 UP 失败: ${buyUp.errorMsg}`);
    return;
  }

  const buyDown = await trading.createMarketOrder({
    tokenId: watcher.market.downTokenId,
    side: 'BUY',
    amount: downAmount,
    orderType: 'FOK',
  });

  if (!buyDown.success) {
    console.log(`[${watcher.coin}] 买入 DOWN 失败，尝试平掉 UP: ${buyDown.errorMsg}`);
    await trading.createMarketOrder({
      tokenId: watcher.market.upTokenId,
      side: 'SELL',
      amount: upAmount * 0.98,
      orderType: 'FOK',
    });
    return;
  }

  positions.set(watcher.market.slug, {
    slug: watcher.market.slug,
    coin: watcher.coin,
    market: watcher.market,
    upAmount,
    downAmount,
    totalCost: notional,
    shares,
    openedAt: Date.now(),
  });
  console.log(
    `[${watcher.coin}] ✅ 建仓完成，总成本 $${notional.toFixed(2)}，持仓数 ${positions.size}`
  );
}

async function enforceExits(sdk: PolymarketSDK) {
  const now = Date.now();
  for (const [slug, position] of Array.from(positions.entries())) {
    const minutesLeft = nowMinutesLeft(position.market);
    if (minutesLeft <= config.exitMinutes) {
      await closePosition(sdk, position, `结算前${config.exitMinutes}分钟`);
    } else if (now - position.openedAt > 12 * 60 * 60 * 1000) {
      await closePosition(sdk, position, '持仓超过12小时');
    }
  }
}

async function closePosition(sdk: PolymarketSDK, position: SpreadPosition, reason: string) {
  positions.delete(position.slug);
  console.log(`[${position.coin}] 平仓 (${reason})`);

  if (config.monitorOnly) {
    console.log(`[${position.coin}] [SIM] 卖出 UP/DOWN 各 ${position.upAmount.toFixed(2)}, ${position.downAmount.toFixed(2)}`);
    return;
  }

  const trading = sdk.tradingService;
  const sellUp = await trading.createMarketOrder({
    tokenId: position.market.upTokenId,
    side: 'SELL',
    amount: position.upAmount * 0.98,
    orderType: 'FOK',
  });
  const sellDown = await trading.createMarketOrder({
    tokenId: position.market.downTokenId,
    side: 'SELL',
    amount: position.downAmount * 0.98,
    orderType: 'FOK',
  });

  console.log(
    `[${position.coin}] 卖出结果 UP=${sellUp.success ? '✓' : sellUp.errorMsg} | DOWN=${sellDown.success ? '✓' : sellDown.errorMsg}`
  );
}

function logStatus() {
  const exposure = totalExposure();
  const open = positions.size;
  if (!statusVerbose) {
    const watchers = selectedCoins
      .map(c => {
        const w = watchersByCoin.get(c);
        if (!w) return `${c}:idle`;
        const lastUpdate = Math.max(w.up.updatedAt, w.down.updatedAt);
        const age = lastUpdate > 0 ? ((Date.now() - lastUpdate) / 1000).toFixed(1) : '-';
        return `${c}:${nowMinutesLeft(w.market).toFixed(1)}m(${age}s)`;
      })
      .join(' | ');
    console.log(`[状态] 持仓=${open} 总成本=$${exposure.toFixed(2)} | Markets=${watchers}`);
    return;
  }

  const formatPrice = (value: number, digits = 4) =>
    Number.isFinite(value) && value > 0 ? value.toFixed(digits) : '-';
  const formatSize = (value: number) => (Number.isFinite(value) && value > 0 ? value.toFixed(0) : '-');
  const formatMoney = (value: number, digits = 2) => (Number.isFinite(value) ? value.toFixed(digits) : '-');
  const formatAge = (value: number) => (Number.isFinite(value) && value >= 0 ? value.toFixed(1) : '-');

  console.log(`[状态] 持仓=${open} 总成本=$${exposure.toFixed(2)} | 监控=${watchersByCoin.size}/${selectedCoins.length}`);

  if (positions.size > 0) {
    const positionsSummary = Array.from(positions.values())
      .map(p => {
        const minutesLeft = nowMinutesLeft(p.market);
        const ageSec = (Date.now() - p.openedAt) / 1000;
        return `${p.coin}:${p.shares}sh $${p.totalCost.toFixed(2)} mLeft=${minutesLeft.toFixed(1)} age=${ageSec.toFixed(0)}s`;
      })
      .join(' | ');
    console.log(`[持仓] ${positionsSummary}`);
  } else {
    console.log('[持仓] none');
  }

  for (const coin of selectedCoins) {
    const w = watchersByCoin.get(coin);
    if (!w) {
      console.log(`[${coin}] idle`);
      continue;
    }

    const minutesLeft = nowMinutesLeft(w.market);
    const lastUpdate = Math.max(w.up.updatedAt, w.down.updatedAt);
    const ageSec = lastUpdate > 0 ? (Date.now() - lastUpdate) / 1000 : Number.NaN;
    const signalAge = w.lastSignal > 0 ? (Date.now() - w.lastSignal) / 1000 : Number.NaN;
    const hasQuotes = w.up.ask > 0 && w.down.ask > 0;
    const estimatedCost = hasQuotes ? estimateCost(w.up.ask, w.down.ask, config) : Number.NaN;
    const lockedProfit = hasQuotes ? 1 - estimatedCost : Number.NaN;
    const totalNotional = hasQuotes ? estimatedCost * config.shareSize : Number.NaN;
    const minDepth = Math.min(w.up.askSize, w.down.askSize);

    let reason = 'ready';
    if (positions.has(w.market.slug)) reason = 'position-open';
    else if (minutesLeft < config.minMinutesLeft) reason = `minutes<${config.minMinutesLeft}`;
    else if (Number.isFinite(signalAge) && signalAge * 1000 < config.signalCooldownMs)
      reason = `cooldown(${signalAge.toFixed(0)}s)`;
    else if (!hasQuotes) reason = 'no-ask';
    else if (w.up.askSize < config.minDepth || w.down.askSize < config.minDepth)
      reason = `depth<${config.minDepth}`;
    else if (lockedProfit < config.minProfit) reason = `profit<${(config.minProfit * 100).toFixed(2)}%`;
    else if (estimatedCost > config.entrySumCap) reason = `cost>${config.entrySumCap}`;
    else if (totalNotional < MIN_ORDER_VALUE_USDC) reason = `notional<${MIN_ORDER_VALUE_USDC}`;
    else if (totalNotional > config.maxPerTrade) reason = `notional>${config.maxPerTrade}`;
    else if (exposure + totalNotional > config.maxExposure) reason = 'maxExposure';

    console.log(
      `[${coin}] mLeft=${minutesLeft.toFixed(1)}m book=${formatAge(ageSec)}s signal=${formatAge(signalAge)}s cost=${formatMoney(estimatedCost, 4)} profit=${formatMoney(lockedProfit * 100, 2)}% notional=$${formatMoney(totalNotional)} depth=${formatSize(minDepth)} reason=${reason}`
    );
    console.log(
      `  UP a=${formatPrice(w.up.ask)}(${formatSize(w.up.askSize)}) b=${formatPrice(w.up.bid)}(${formatSize(w.up.bidSize)}) | DOWN a=${formatPrice(w.down.ask)}(${formatSize(w.down.askSize)}) b=${formatPrice(w.down.bid)}(${formatSize(w.down.bidSize)})`
    );
  }
}

async function verifyTradingReadiness(sdk: PolymarketSDK) {
  try {
    const { balance, allowance } = await sdk.tradingService.getBalanceAllowance('COLLATERAL');
    console.log(`余额: $${balance.toFixed(2)} | Allowance: $${allowance.toFixed(2)}`);
    if (balance < config.maxPerTrade) {
      console.warn('⚠️ 账户余额低于单笔交易上限，可能无法完成下单');
    }
    if (allowance < config.maxExposure) {
      console.warn('⚠️ Allowance 低于 maxExposure，如需更高仓位请重新授权');
    }
  } catch (error) {
    console.warn('无法检查余额/授权，继续运行:', error);
  }
}

async function cleanup(sdk: PolymarketSDK) {
  // 取消统一订阅
  if (unifiedSubscription) {
    unifiedSubscription.unsubscribe();
    unifiedSubscription = null;
  }
  tokenToWatcher.clear();
  watchersByCoin.clear();
  sdk.stop?.();
}

async function promptForPrivateKey(): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const question = (query: string) => new Promise<string>(resolve => rl.question(query, resolve));
  let key = '';
  while (!key) {
    const answer = await question('请输入 Polymarket 私钥 (0x...): ');
    if (answer && answer.startsWith('0x') && answer.length > 10) {
      key = answer.trim();
    } else {
      console.log('无效的私钥，请重新输入。');
    }
  }
  rl.close();
  return key;
}

main().catch((err) => {
  console.error('运行失败:', err);
  process.exit(1);
});
