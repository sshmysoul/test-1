/**
 * DipArb Multi-Coin TUI Dashboard
 *
 * 同时监控 BTC/ETH/SOL/XRP 四个币种的 15 分钟市场
 * 显示套利机会和实时价格
 *
 * 运行:
 *   pnpm tsx scripts/dip-arb-multi-tui.ts
 */

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const blessed = require('blessed');
const contrib = require('blessed-contrib');

import { PolymarketSDK } from '../src/index.js';
import type { DipArbMarketConfig } from '../src/services/dip-arb-types.js';

// ========== 类型定义 ==========
type Coin = 'BTC' | 'ETH' | 'SOL' | 'XRP';

interface CoinState {
  coin: Coin;
  market: DipArbMarketConfig | null;
  upAsk: number;   // UP 卖价 (买入价)
  upBid: number;   // UP 买价 (卖出价)
  downAsk: number; // DOWN 卖价 (买入价)
  downBid: number; // DOWN 买价 (卖出价)
  sum: number;
  spread: number;
  arbOpportunity: 'NONE' | 'LONG' | 'SHORT' | 'DIP';
  arbProfit: number;
  priceHistory: { time: number; upAsk: number; downAsk: number }[];
  lastDip: { side: 'UP' | 'DOWN'; percent: number; time: number } | null;
  leg1: { side: string; price: number } | null;
  leg2: { side: string; price: number } | null;
  status: 'SCANNING' | 'MONITORING' | 'LEG1_FILLED' | 'COMPLETED';
  endTime: Date | null;
}

// ========== 全局状态 ==========
const coins: Coin[] = ['BTC', 'ETH', 'SOL', 'XRP'];
const coinStates: Map<Coin, CoinState> = new Map();

// 初始化每个币种状态
coins.forEach(coin => {
  coinStates.set(coin, {
    coin,
    market: null,
    upAsk: 0,
    upBid: 0,
    downAsk: 0,
    downBid: 0,
    sum: 1.0,
    spread: 0,
    arbOpportunity: 'NONE',
    arbProfit: 0,
    priceHistory: [],
    lastDip: null,
    leg1: null,
    leg2: null,
    status: 'SCANNING',
    endTime: null,
  });
});

const logs: string[] = [];
let totalProfit = 0;
let totalRounds = 0;

// ========== TUI 界面 ==========
const screen = blessed.screen({
  smartCSR: true,
  title: 'Polymarket 15M Multi-Coin Arbitrage',
});

// 创建 Grid 布局
const grid = new contrib.grid({ rows: 12, cols: 12, screen });

// 顶部标题
const headerBox = grid.set(0, 0, 1, 12, blessed.box, {
  content: '{bold}{cyan-fg} Polymarket 15M Arbitrage Dashboard | BTC | ETH | SOL | XRP {/cyan-fg}{/bold}',
  tags: true,
  style: { fg: 'white', bg: 'black' },
});

// ========== 四个币种面板 ==========
const coinBoxes: Map<Coin, any> = new Map();
const coinCharts: Map<Coin, any> = new Map();

// BTC (左上)
coinBoxes.set('BTC', grid.set(1, 0, 4, 3, blessed.box, {
  label: ' BTC ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'yellow' }, label: { fg: 'yellow', bold: true } },
}));

// ETH (右上)
coinBoxes.set('ETH', grid.set(1, 3, 4, 3, blessed.box, {
  label: ' ETH ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'cyan' }, label: { fg: 'cyan', bold: true } },
}));

// SOL (左下)
coinBoxes.set('SOL', grid.set(5, 0, 4, 3, blessed.box, {
  label: ' SOL ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'magenta' }, label: { fg: 'magenta', bold: true } },
}));

// XRP (右下)
coinBoxes.set('XRP', grid.set(5, 3, 4, 3, blessed.box, {
  label: ' XRP ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'green' }, label: { fg: 'green', bold: true } },
}));

// ========== 套利机会面板 ==========
const arbTable = grid.set(1, 6, 4, 6, contrib.table, {
  label: ' Arbitrage Opportunities ',
  keys: true,
  fg: 'white',
  interactive: false,
  columnSpacing: 2,
  columnWidth: [6, 8, 8, 8, 10, 12],
  border: { type: 'line' },
  style: {
    border: { fg: 'red' },
    header: { fg: 'cyan', bold: true },
  },
});

// ========== 价格走势图 ==========
const priceChart = grid.set(5, 6, 4, 6, contrib.line, {
  label: ' Price Sum (UP + DOWN) - Target < 0.95 ',
  showLegend: true,
  legend: { width: 8 },
  style: {
    line: 'yellow',
    text: 'white',
    baseline: 'white',
    border: { fg: 'blue' },
  },
  wholeNumbersOnly: false,
  minY: 0.85,
  maxY: 1.05,
});

// ========== 日志面板 ==========
const logBox = grid.set(9, 0, 3, 8, contrib.log, {
  label: ' Activity Log ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'white' } },
  bufferLength: 50,
});

// ========== 统计面板 ==========
const statsBox = grid.set(9, 8, 3, 4, blessed.box, {
  label: ' Statistics ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'green' }, label: { fg: 'green' } },
});

// ========== 更新函数 ==========
function updateCoinBox(coin: Coin) {
  const state = coinStates.get(coin)!;
  const box = coinBoxes.get(coin)!;

  // 套利计算：买入两边的成本 = upAsk + downAsk
  const buySum = state.upAsk + state.downAsk;
  // 卖出两边的收入 = upBid + downBid
  const sellSum = state.upBid + state.downBid;

  const arbColor = buySum < 0.95 ? 'green' : buySum < 0.98 ? 'yellow' : 'white';
  const statusColor = state.status === 'LEG1_FILLED' ? 'yellow' :
                      state.status === 'COMPLETED' ? 'green' : 'white';

  // 计算剩余时间
  let timeLeft = '--:--';
  if (state.endTime) {
    const ms = state.endTime.getTime() - Date.now();
    if (ms > 0) {
      const mins = Math.floor(ms / 60000);
      const secs = Math.floor((ms % 60000) / 1000);
      timeLeft = `${mins}:${secs.toString().padStart(2, '0')}`;
    } else {
      timeLeft = 'ENDED';
    }
  }

  // 显示 Ask/Bid 价格
  let content = `{bold}UP{/bold}  Ask:${state.upAsk.toFixed(2)} Bid:${state.upBid.toFixed(2)}\n`;
  content += `{bold}DOWN{/bold} Ask:${state.downAsk.toFixed(2)} Bid:${state.downBid.toFixed(2)}\n`;
  content += `{bold}Buy:{/bold} {${arbColor}-fg}$${buySum.toFixed(3)}{/${arbColor}-fg} `;
  content += `{bold}Sell:{/bold} $${sellSum.toFixed(3)}\n`;
  content += `{bold}Time:{/bold} ${timeLeft} {${statusColor}-fg}${state.status}{/${statusColor}-fg}`;

  if (state.leg1) {
    content += `\n{bold}Leg1:{/bold} ${state.leg1.side} @${state.leg1.price.toFixed(3)}`;
  }

  // 套利信号：买入成本 < $1 时有套利空间
  if (buySum < 0.98 && buySum > 0) {
    const profitPct = ((1 - buySum) * 100).toFixed(1);
    content += `\n{green-fg}>>> LONG +${profitPct}%{/green-fg}`;
  }

  box.setContent(content);
}

function updateArbTable() {
  const headers = ['Coin', 'UP Ask', 'DN Ask', 'BuySum', 'Profit', 'Signal'];
  const data: string[][] = [];

  coins.forEach(coin => {
    const state = coinStates.get(coin)!;
    const buySum = state.upAsk + state.downAsk;  // 买入成本
    const profit = 1 - buySum;
    const profitPct = (profit * 100).toFixed(2);

    let signal = '-';
    let signalColor = '';
    if (profit > 0.05) {
      signal = 'STRONG';
      signalColor = '{green-fg}';
    } else if (profit > 0.02) {
      signal = 'GOOD';
      signalColor = '{yellow-fg}';
    } else if (profit > 0) {
      signal = 'WEAK';
      signalColor = '{white-fg}';
    } else {
      signal = 'NONE';
      signalColor = '{red-fg}';
    }

    data.push([
      coin,
      state.upAsk.toFixed(2),
      state.downAsk.toFixed(2),
      buySum.toFixed(3),
      `${profit > 0 ? '+' : ''}${profitPct}%`,
      `${signalColor}${signal}{/}`,
    ]);
  });

  // 按利润排序
  data.sort((a, b) => parseFloat(b[4]) - parseFloat(a[4]));

  arbTable.setData({ headers, data });
}

function updatePriceChart() {
  const chartData: any[] = [];
  const colors = ['yellow', 'cyan', 'magenta', 'green'];

  coins.forEach((coin, idx) => {
    const state = coinStates.get(coin)!;
    const history = state.priceHistory.slice(-60);

    if (history.length > 1) {
      chartData.push({
        title: coin,
        x: history.map((_, i) => i.toString()),
        y: history.map(h => h.upAsk + h.downAsk),  // 买入成本
        style: { line: colors[idx] },
      });
    }
  });

  if (chartData.length > 0) {
    priceChart.setData(chartData);
  }
}

function updateStats() {
  let bestCoin = 'N/A';
  let bestProfit = -999;

  coins.forEach(coin => {
    const state = coinStates.get(coin)!;
    const buySum = state.upAsk + state.downAsk;
    const profit = 1 - buySum;
    if (profit > bestProfit && buySum > 0) {
      bestProfit = profit;
      bestCoin = coin;
    }
  });

  const profitStr = bestProfit > -999 ? `${(bestProfit * 100).toFixed(2)}%` : 'N/A';

  statsBox.setContent(
    `{bold}Total Rounds:{/bold} ${totalRounds}\n` +
    `{bold}Total Profit:{/bold} {green-fg}$${totalProfit.toFixed(2)}{/green-fg}\n` +
    `{bold}Best Coin:{/bold} {yellow-fg}${bestCoin}{/yellow-fg}\n` +
    `{bold}Best Profit:{/bold} ${profitStr}\n\n` +
    `{cyan-fg}[q] Quit  [r] Refresh{/cyan-fg}`
  );
}

function log(message: string) {
  const time = new Date().toLocaleTimeString('en-US', { hour12: false });
  logs.push(`[${time}] ${message}`);
  logBox.log(`{white-fg}[${time}]{/white-fg} ${message}`);
}

function render() {
  coins.forEach(coin => updateCoinBox(coin));
  updateArbTable();
  updatePriceChart();
  updateStats();
  screen.render();
}

// ========== SDK 集成 ==========
async function main() {
  log('{cyan-fg}Initializing SDK...{/cyan-fg}');
  render();

  const privateKey = process.env.POLYMARKET_PRIVATE_KEY;
  const isMonitorMode = !privateKey;

  if (isMonitorMode) {
    log('{yellow-fg}Monitor mode - no trading{/yellow-fg}');
  }

  const sdk = await PolymarketSDK.create({
    privateKey: privateKey || '0x' + '1'.repeat(64),
  });

  log('{green-fg}SDK initialized{/green-fg}');

  // 先连接 WebSocket
  log('{cyan-fg}Connecting WebSocket...{/cyan-fg}');
  render();
  sdk.connect();

  // 等待连接
  await new Promise<void>((resolve) => {
    const checkConnection = setInterval(() => {
      if (sdk.realtime.isConnected?.()) {
        clearInterval(checkConnection);
        resolve();
      }
    }, 100);
    // 5秒超时
    setTimeout(() => {
      clearInterval(checkConnection);
      resolve();
    }, 5000);
  });

  log('{green-fg}WebSocket connected{/green-fg}');

  // 扫描所有币种的市场
  log('{cyan-fg}Scanning markets...{/cyan-fg}');
  render();

  // 收集所有 token IDs
  const allTokenIds: string[] = [];
  const tokenToCoin = new Map<string, { coin: Coin; isUp: boolean }>();

  for (const coin of coins) {
    try {
      const markets = await sdk.dipArb.scanUpcomingMarkets({
        coin,
        duration: '15m',
        minMinutesUntilEnd: 1,  // 只要还有1分钟就监控
        maxMinutesUntilEnd: 15, // 最多15分钟（当前轮次）
        limit: 1,
      });

      if (markets.length > 0) {
        const market = markets[0];
        const state = coinStates.get(coin)!;
        state.market = market;
        state.endTime = market.endTime;
        state.status = 'MONITORING';

        // 收集 token IDs
        allTokenIds.push(market.upTokenId, market.downTokenId);
        tokenToCoin.set(market.upTokenId, { coin, isUp: true });
        tokenToCoin.set(market.downTokenId, { coin, isUp: false });

        log(`{green-fg}${coin}:{/green-fg} Found market - ends ${market.endTime.toLocaleTimeString()}`);
      } else {
        log(`{yellow-fg}${coin}:{/yellow-fg} No active market`);
        const state = coinStates.get(coin)!;
        state.status = 'SCANNING';
      }
    } catch (error) {
      log(`{red-fg}${coin}:{/red-fg} Error - ${error}`);
    }

    render();
  }

  // 单一订阅所有 tokens
  if (allTokenIds.length > 0) {
    log(`{cyan-fg}Subscribing to ${allTokenIds.length} tokens...{/cyan-fg}`);
    render();

    sdk.realtime.subscribeMarkets(allTokenIds, {
      onOrderbook: (book: any) => {
        // 注意：WebSocket 返回的是 assetId
        const bookId = book.assetId || book.tokenId || book.asset_id;
        const match = tokenToCoin.get(bookId);
        if (!match) return;

        const coinState = coinStates.get(match.coin)!;

        // 获取真实的 ask 和 bid 价格
        const ask = book.asks?.[0]?.price !== undefined ? parseFloat(book.asks[0].price) : null;
        const bid = book.bids?.[0]?.price !== undefined ? parseFloat(book.bids[0].price) : null;

        if (match.isUp) {
          if (ask !== null) coinState.upAsk = ask;
          if (bid !== null) coinState.upBid = bid;
        } else {
          if (ask !== null) coinState.downAsk = ask;
          if (bid !== null) coinState.downBid = bid;
        }

        // 记录价格历史 (用于图表)
        if (coinState.upAsk > 0 && coinState.downAsk > 0) {
          coinState.priceHistory.push({
            time: Date.now(),
            upAsk: coinState.upAsk,
            downAsk: coinState.downAsk,
          });
          if (coinState.priceHistory.length > 300) {
            coinState.priceHistory = coinState.priceHistory.slice(-300);
          }
        }

        // 检测套利机会 (买入成本 = upAsk + downAsk)
        const buySum = coinState.upAsk + coinState.downAsk;
        if (buySum > 0 && buySum < 0.95) {
          coinState.arbOpportunity = 'LONG';
          coinState.arbProfit = 1 - buySum;
        } else {
          coinState.arbOpportunity = 'NONE';
          coinState.arbProfit = 0;
        }

        coinState.sum = buySum;
      },
    });

    log(`{green-fg}Subscribed to all markets{/green-fg}`);
  }

  // 定期刷新 (5ms = 200 FPS)
  setInterval(render, 5);

  // 定期检查市场结束并重新扫描
  setInterval(async () => {
    const newTokenIds: string[] = [];
    const newTokenToCoin = new Map<string, { coin: Coin; isUp: boolean }>();

    for (const coin of coins) {
      const state = coinStates.get(coin)!;
      if (state.endTime && Date.now() > state.endTime.getTime()) {
        log(`{yellow-fg}${coin}:{/yellow-fg} Market ended, rescanning...`);
        state.status = 'SCANNING';
        state.market = null;
        state.endTime = null;
        state.upAsk = 0;
        state.upBid = 0;
        state.downAsk = 0;
        state.downBid = 0;

        try {
          const markets = await sdk.dipArb.scanUpcomingMarkets({
            coin,
            duration: '15m',
            minMinutesUntilEnd: 2,
            maxMinutesUntilEnd: 20,
            limit: 1,
          });

          if (markets.length > 0) {
            const market = markets[0];
            state.market = market;
            state.endTime = market.endTime;
            state.status = 'MONITORING';

            newTokenIds.push(market.upTokenId, market.downTokenId);
            newTokenToCoin.set(market.upTokenId, { coin, isUp: true });
            newTokenToCoin.set(market.downTokenId, { coin, isUp: false });

            log(`{green-fg}${coin}:{/green-fg} New market found`);
          }
        } catch (e) {
          // ignore
        }
      }
    }

    // 订阅新的 tokens
    if (newTokenIds.length > 0) {
      sdk.realtime.subscribeMarkets(newTokenIds, {
        onOrderbook: (book: any) => {
          const bookId = book.assetId || book.tokenId || book.asset_id;
          const match = newTokenToCoin.get(bookId);
          if (!match) return;

          const coinState = coinStates.get(match.coin)!;
          const ask = book.asks?.[0]?.price !== undefined ? parseFloat(book.asks[0].price) : null;
          const bid = book.bids?.[0]?.price !== undefined ? parseFloat(book.bids[0].price) : null;

          if (match.isUp) {
            if (ask !== null) coinState.upAsk = ask;
            if (bid !== null) coinState.upBid = bid;
          } else {
            if (ask !== null) coinState.downAsk = ask;
            if (bid !== null) coinState.downBid = bid;
          }

          const buySum = coinState.upAsk + coinState.downAsk;
          coinState.sum = buySum;
        },
      });
    }
  }, 30000);

  render();
}

// ========== 快捷键 ==========
screen.key(['escape', 'q', 'C-c'], () => {
  process.exit(0);
});

screen.key(['r'], () => {
  log('{cyan-fg}Refreshing...{/cyan-fg}');
  render();
});

// ========== 启动 ==========
main().catch((error) => {
  console.error('Failed to start:', error);
  process.exit(1);
});
