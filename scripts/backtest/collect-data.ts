/**
 * 实时数据收集器
 * 收集真实市场数据保存为 JSON 文件用于回测
 *
 * 运行: tsx scripts/backtest/collect-data.ts
 */

import { PolymarketSDK } from '../../src/index.js';
import * as fs from 'fs';
import * as path from 'path';

type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';

interface DataPoint {
  timestamp: number;
  coin: Coin;
  upAsk: number;
  upBid: number;
  upAskSize: number;
  downAsk: number;
  downBid: number;
  downAskSize: number;
  binancePrice?: number;
  marketEndTime: number;
  marketSlug: string;
}

const DATA_DIR = './scripts/backtest/data';
const coins: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];

async function main() {
  console.log('╔════════════════════════════════════════════════════════════╗');
  console.log('║          实时数据收集器                                     ║');
  console.log('╚════════════════════════════════════════════════════════════╝');
  console.log('按 Ctrl+C 停止收集\n');

  // 创建数据目录
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const sdk = new PolymarketSDK();
  const dataPoints: DataPoint[] = [];
  const lastSnapshots: Map<Coin, DataPoint> = new Map();
  let totalPoints = 0;
  let pendingWrites = 0;
  let lastPersistTime = Date.now();

  // 加载已有数据
  const dataFile = path.join(DATA_DIR, `market-data-${new Date().toISOString().split('T')[0]}.json`);
  if (fs.existsSync(dataFile)) {
    const existing = JSON.parse(fs.readFileSync(dataFile, 'utf-8'));
    dataPoints.push(...existing);
    totalPoints = dataPoints.length;
    console.log(`加载已有数据: ${totalPoints} 条\n`);

    const latestByCoin = new Map<Coin, DataPoint>();
    for (const point of existing) {
      latestByCoin.set(point.coin as Coin, point);
    }
    for (const [coin, point] of latestByCoin) {
      lastSnapshots.set(coin, point);
    }

    try {
      const stats = fs.statSync(dataFile);
      lastPersistTime = stats.mtimeMs;
    } catch {
      // ignore
    }
  }

  // 连接 WebSocket
  console.log('连接 WebSocket...');
  sdk.connect();
  await new Promise(r => setTimeout(r, 2000));
  console.log('已连接\n');

  // 获取 Binance 价格的辅助函数
  const binancePrices: Map<Coin, number> = new Map();
  const binanceFetchLogged = new Set<Coin>();
  const snapshotSkipLogged = new Set<Coin>();

  async function updateBinancePrices() {
    for (const coin of coins) {
      try {
        const symbol = coin === 'BTC' ? 'BTCUSDT' :
                       coin === 'ETH' ? 'ETHUSDT' :
                       coin === 'SOL' ? 'SOLUSDT' : 'XRPUSDT';
        const price = await sdk.binance.getCurrentPrice(symbol);
        binancePrices.set(coin, price);
        binanceFetchLogged.delete(coin);
      } catch (e) {
        if (!binanceFetchLogged.has(coin)) {
          console.log(`${coin}: Binance 价格获取失败，沿用上一笔数据`);
          binanceFetchLogged.add(coin);
        }
      }
    }
  }

  // 初始获取 Binance 价格
  await updateBinancePrices();

  // 每分钟更新 Binance 价格
  setInterval(updateBinancePrices, 60000);

  // 当前市场状态
  const marketStates: Map<Coin, {
    market: any;
    upAsk: number;
    upBid: number;
    upAskSize: number;
    downAsk: number;
    downBid: number;
    downAskSize: number;
  }> = new Map();

  // 扫描市场并订阅
  async function scanAndSubscribe() {
    const allTokenIds: string[] = [];
    const tokenToCoin = new Map<string, { coin: Coin; isUp: boolean }>();

    for (const coin of coins) {
      try {
        const markets = await sdk.dipArb.scanUpcomingMarkets({
          coin,
          duration: '15m',
          minMinutesUntilEnd: 1,
          maxMinutesUntilEnd: 15,
          limit: 1,
        });

        if (markets.length > 0) {
          const m = markets[0];
          marketStates.set(coin, {
            market: m,
            upAsk: 0, upBid: 0, upAskSize: 0,
            downAsk: 0, downBid: 0, downAskSize: 0,
          });

          allTokenIds.push(m.upTokenId, m.downTokenId);
          tokenToCoin.set(m.upTokenId, { coin, isUp: true });
          tokenToCoin.set(m.downTokenId, { coin, isUp: false });

          console.log(`${coin}: ${m.slug}`);
        }
      } catch (e) {
        console.log(`${coin}: 错误`);
      }
    }

    if (allTokenIds.length > 0) {
      sdk.realtime.subscribeMarkets(allTokenIds, {
        onOrderbook: (book: any) => {
          const id = book.assetId || book.tokenId;
          const match = tokenToCoin.get(id);
          if (!match) return;

          const state = marketStates.get(match.coin);
          if (!state) return;

          if (match.isUp) {
            if (book.asks?.[0]) {
              state.upAsk = parseFloat(book.asks[0].price);
              state.upAskSize = parseFloat(book.asks[0].size);
            }
            if (book.bids?.[0]) {
              state.upBid = parseFloat(book.bids[0].price);
            }
          } else {
            if (book.asks?.[0]) {
              state.downAsk = parseFloat(book.asks[0].price);
              state.downAskSize = parseFloat(book.asks[0].size);
            }
            if (book.bids?.[0]) {
              state.downBid = parseFloat(book.bids[0].price);
            }
          }
        },
      });
    }
  }

  await scanAndSubscribe();

  // 每分钟记录数据点
  function shouldRecordSnapshot(coin: Coin, point: DataPoint): boolean {
    const prev = lastSnapshots.get(coin);
    if (!prev) return true;
    const sameBook = Math.abs(prev.upAsk - point.upAsk) < 1e-6 &&
      Math.abs(prev.upBid - point.upBid) < 1e-6 &&
      Math.abs(prev.downAsk - point.downAsk) < 1e-6 &&
      Math.abs(prev.downBid - point.downBid) < 1e-6 &&
      Math.abs(prev.upAskSize - point.upAskSize) < 1e-6 &&
      Math.abs(prev.downAskSize - point.downAskSize) < 1e-6 &&
      prev.marketSlug === point.marketSlug;
    return !sameBook;
  }

  function persistData(force: boolean = false) {
    const now = Date.now();
    if (!force && pendingWrites < 5 && now - lastPersistTime < 5 * 60 * 1000) {
      return;
    }
    fs.writeFileSync(dataFile, JSON.stringify(dataPoints, null, 2));
    pendingWrites = 0;
    lastPersistTime = now;
    console.log(`  已保存到 ${dataFile}`);
  }

  const collectInterval = setInterval(() => {
    const now = Date.now();

    for (const [coin, state] of marketStates) {
      if (!state.market || state.upAsk === 0 || state.downAsk === 0) continue;
      const binancePrice = binancePrices.get(coin);
      if (binancePrice === undefined) {
        if (!snapshotSkipLogged.has(coin)) {
          console.log(`${coin}: Binance 价格缺失，跳过写入`);
          snapshotSkipLogged.add(coin);
        }
        continue;
      } else {
        snapshotSkipLogged.delete(coin);
      }

      const point: DataPoint = {
        timestamp: now,
        coin,
        upAsk: state.upAsk,
        upBid: state.upBid,
        upAskSize: state.upAskSize,
        downAsk: state.downAsk,
        downBid: state.downBid,
        downAskSize: state.downAskSize,
        binancePrice,
        marketEndTime: state.market.endTime.getTime(),
        marketSlug: state.market.slug,
      };

      if (!shouldRecordSnapshot(coin, point)) continue;

      dataPoints.push(point);
      totalPoints++;
      pendingWrites++;
      lastSnapshots.set(coin, point);
    }

    // 输出状态
    const time = new Date().toLocaleTimeString();
    console.log(`[${time}] 已收集 ${totalPoints} 条数据`);

    persistData();
  }, 60000); // 每分钟

  // 每15分钟重新扫描市场
  const rescanInterval = setInterval(async () => {
    console.log('\n重新扫描市场...');
    await scanAndSubscribe();
  }, 15 * 60 * 1000);

  // 优雅退出
  process.on('SIGINT', () => {
    console.log('\n\n正在保存数据...');
    clearInterval(collectInterval);
    clearInterval(rescanInterval);
    persistData(true);
    console.log(`已保存 ${dataPoints.length} 条数据到 ${dataFile}`);
    process.exit(0);
  });

  console.log('\n开始收集数据 (每分钟一次)...\n');
}

main().catch(console.error);
