/**
 * DipArb TUI Dashboard
 *
 * 终端仪表盘，类似截图中的界面
 *
 * 安装依赖:
 *   pnpm add blessed blessed-contrib @types/blessed
 *
 * 运行:
 *   export POLYMARKET_PRIVATE_KEY=0x你的私钥
 *   pnpm tsx scripts/dip-arb-tui.ts
 */

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const blessed = require('blessed');
const contrib = require('blessed-contrib');

import { PolymarketSDK } from '../src/index.js';
import type {
  DipArbSignal,
  DipArbExecutionResult,
  DipArbRoundResult,
  DipArbMarketConfig,
  DipArbNewRoundEvent,
  DipArbLeg1Signal,
} from '../src/services/dip-arb-types.js';

// ========== 配置 ==========
const CONFIG = {
  coin: 'BTC' as const,        // 监控币种: BTC, ETH, SOL, XRP
  duration: '15m' as const,    // 市场时长: 5m, 15m
  shares: 20,                  // 每次交易份额
  sumTarget: 0.95,             // 总成本目标
  dipThreshold: 0.25,          // 暴跌阈值 (25%)
  slidingWindowMs: 3000,       // 滑动窗口 (3秒)
  leg2TimeoutSeconds: 180,     // Leg2 超时 (3分钟)
  autoExecute: true,           // 自动执行交易
  autoMerge: true,             // 自动合并
};

// ========== 状态 ==========
interface Position {
  market: string;
  side: 'Up' | 'Down';
  shares: number;
  entryPrice: number;
  currentPrice: number;
  pnl: number;
  pnlPercent: number;
}

interface AppState {
  leg1: {
    status: 'WAITING' | 'FILLED' | 'EXPIRED';
    side: string;
    price: number;
  };
  leg2: {
    status: 'WAITING' | 'MONITORING' | 'FILLED';
    side: string;
    price: number;
  };
  positions: Position[];
  priceHistory: { time: number; up: number; down: number }[];
  logs: string[];
  arbLogs: string[];
  stats: {
    rounds: number;
    successful: number;
    profit: number;
    wallet: string;
  };
  market: {
    name: string;
    endTime: Date | null;
    spread: number;
  };
  currentPrices: {
    up: number;
    down: number;
  };
}

const state: AppState = {
  leg1: { status: 'WAITING', side: 'NONE', price: 0 },
  leg2: { status: 'WAITING', side: 'MONITORING', price: 0 },
  positions: [],
  priceHistory: [],
  logs: [],
  arbLogs: [],
  stats: { rounds: 0, successful: 0, profit: 0, wallet: '' },
  market: { name: '', endTime: null, spread: 1.0 },
  currentPrices: { up: 0.5, down: 0.5 },
};

// ========== TUI 界面 ==========
const screen = blessed.screen({
  smartCSR: true,
  title: `${CONFIG.coin}-Dump-Arb Dashboard`,
});

// 创建 Grid 布局
const grid = new contrib.grid({ rows: 12, cols: 12, screen });

// 顶部标题栏
const headerBox = grid.set(0, 0, 1, 12, blessed.box, {
  content: `{bold}{cyan-fg} ▶ [1] ${CONFIG.coin}-Dump-Arb{/cyan-fg}{/bold}`,
  tags: true,
  style: { fg: 'white', bg: 'black' },
});

// Leg 1 状态框
const leg1Box = grid.set(1, 0, 3, 3, blessed.box, {
  label: ' Leg 1 ',
  tags: true,
  border: { type: 'line' },
  style: {
    border: { fg: 'cyan' },
    label: { fg: 'cyan' },
  },
});

// Leg 2 状态框
const leg2Box = grid.set(1, 3, 3, 3, blessed.box, {
  label: ' Leg 2 ',
  tags: true,
  border: { type: 'line' },
  style: {
    border: { fg: 'cyan' },
    label: { fg: 'cyan' },
  },
});

// Portfolio 信息框
const portfolioBox = grid.set(1, 6, 2, 3, blessed.box, {
  label: ' Portfolio ',
  tags: true,
  border: { type: 'line' },
  style: {
    border: { fg: 'yellow' },
    label: { fg: 'yellow' },
  },
});

// Monitor 信息框
const monitorBox = grid.set(3, 6, 2, 3, blessed.box, {
  label: ' Monitor ',
  tags: true,
  border: { type: 'line' },
  style: {
    border: { fg: 'magenta' },
    label: { fg: 'magenta' },
  },
});

// Active Positions 表格
const positionsTable = grid.set(4, 0, 3, 6, contrib.table, {
  label: ' Active Positions ',
  keys: true,
  fg: 'white',
  selectedFg: 'white',
  selectedBg: 'blue',
  interactive: false,
  columnSpacing: 2,
  columnWidth: [30, 8, 10, 12, 12, 15],
  border: { type: 'line' },
  style: {
    border: { fg: 'green' },
    header: { fg: 'cyan', bold: true },
  },
});

// Price Chart
const priceChart = grid.set(4, 6, 3, 6, contrib.line, {
  label: ` Price Chart (${CONFIG.duration}) | UP: $0.50 | DOWN: $0.50 `,
  showLegend: true,
  legend: { width: 12 },
  style: {
    line: 'yellow',
    text: 'white',
    baseline: 'white',
    border: { fg: 'blue' },
  },
  xLabelPadding: 3,
  xPadding: 5,
  wholeNumbersOnly: false,
  minY: 0,
  maxY: 1,
});

// 策略日志
const strategyLog = grid.set(7, 0, 5, 6, contrib.log, {
  label: ' Strategy Logs ',
  tags: true,
  border: { type: 'line' },
  style: {
    border: { fg: 'white' },
  },
  bufferLength: 100,
});

// 套利日志
const arbLog = grid.set(7, 6, 5, 6, contrib.log, {
  label: ` ${CONFIG.coin} Dump Arbitrage Logs `,
  tags: true,
  border: { type: 'line' },
  style: {
    border: { fg: 'yellow' },
  },
  bufferLength: 50,
});

// ========== 更新函数 ==========
function updateLeg1() {
  const { status, side, price } = state.leg1;
  const statusColor = status === 'FILLED' ? 'green' : status === 'EXPIRED' ? 'red' : 'yellow';
  leg1Box.setContent(
    `{bold}Status:{/bold} {${statusColor}-fg}${status}{/${statusColor}-fg}\n\n` +
    `{bold}Side:{/bold} ${side}\n` +
    `{bold}Price:{/bold} $${price.toFixed(4)}`
  );
}

function updateLeg2() {
  const { status, side, price } = state.leg2;
  const statusColor = status === 'FILLED' ? 'green' : status === 'MONITORING' ? 'cyan' : 'yellow';
  leg2Box.setContent(
    `{bold}Status:{/bold} {${statusColor}-fg}${status}{/${statusColor}-fg}\n\n` +
    `{bold}Side:{/bold} ${side}\n` +
    `{bold}Price:{/bold} $${price.toFixed(4)}`
  );
}

function updatePortfolio() {
  const { wallet, profit } = state.stats;
  const profitColor = profit >= 0 ? 'green' : 'red';
  portfolioBox.setContent(
    `{bold}Wallet:{/bold} ${wallet.slice(0, 8)}...${wallet.slice(-4)}\n` +
    `{bold}Profit:{/bold} {${profitColor}-fg}$${profit.toFixed(2)}{/${profitColor}-fg}`
  );
}

function updateMonitor() {
  const { spread } = state.market;
  const { up, down } = state.currentPrices;
  const sum = up + down;
  monitorBox.setContent(
    `{bold}Spread:{/bold} ${sum.toFixed(4)} / ${(1 - sum).toFixed(2)}\n` +
    `{bold}Dump:{/bold} {cyan-fg}o{/cyan-fg} Monitoring\n` +
    `{bold}Status:{/bold} {yellow-fg}WAITING{/yellow-fg}`
  );
}

function updatePositions() {
  const headers = ['Market', 'Side', 'Shares', 'Entry', 'Current', 'PnL'];
  const data = state.positions.map(p => {
    const pnlColor = p.pnl >= 0 ? '{green-fg}' : '{red-fg}';
    return [
      p.market.slice(0, 28) + '...',
      p.side,
      p.shares.toString(),
      `$${p.entryPrice.toFixed(3)}`,
      `$${p.currentPrice.toFixed(3)}`,
      `${pnlColor}$${p.pnl.toFixed(2)} (${p.pnlPercent >= 0 ? '+' : ''}${p.pnlPercent.toFixed(1)}%){/}`,
    ];
  });
  positionsTable.setData({ headers, data });
}

function updatePriceChart() {
  const history = state.priceHistory.slice(-60); // 最近 60 个点
  if (history.length < 2) return;

  const upData = {
    title: 'UP',
    x: history.map((_, i) => i.toString()),
    y: history.map(h => h.up),
    style: { line: 'yellow' },
  };

  const downData = {
    title: 'DOWN',
    x: history.map((_, i) => i.toString()),
    y: history.map(h => h.down),
    style: { line: 'cyan' },
  };

  priceChart.setData([upData, downData]);

  // 更新标签
  const lastUp = history[history.length - 1]?.up || 0;
  const lastDown = history[history.length - 1]?.down || 0;
  priceChart.setLabel(` Price Chart (${CONFIG.duration}) | UP: $${lastUp.toFixed(2)} | DOWN: $${lastDown.toFixed(2)} `);
}

function log(message: string) {
  const time = new Date().toLocaleTimeString('en-US', { hour12: false });
  state.logs.push(`[${time}] ${message}`);
  strategyLog.log(`{white-fg}[${time}]{/white-fg} ${message}`);
}

function arbLogMessage(message: string) {
  const time = new Date().toLocaleTimeString('en-US', { hour12: false });
  state.arbLogs.push(`[${time}] ${message}`);
  arbLog.log(`{white-fg}[${time}]{/white-fg} ${message}`);
}

function render() {
  updateLeg1();
  updateLeg2();
  updatePortfolio();
  updateMonitor();
  updatePositions();
  updatePriceChart();
  screen.render();
}

// ========== SDK 集成 ==========
async function main() {
  const privateKey = process.env.POLYMARKET_PRIVATE_KEY;
  const isMonitorMode = !privateKey;

  if (isMonitorMode) {
    log('{yellow-fg}Monitor mode - no trading{/yellow-fg}');
  } else {
    log('{green-fg}Trading mode enabled{/green-fg}');
  }

  // 创建 SDK
  const sdk = await PolymarketSDK.create({
    privateKey: privateKey || '0x' + '1'.repeat(64),
  });

  // 获取钱包地址
  state.stats.wallet = sdk.tradingService?.getAddress?.() || '0x' + '0'.repeat(40);
  updatePortfolio();

  // 配置策略
  sdk.dipArb.updateConfig({
    shares: CONFIG.shares,
    sumTarget: CONFIG.sumTarget,
    slidingWindowMs: CONFIG.slidingWindowMs,
    dipThreshold: CONFIG.dipThreshold,
    leg2TimeoutSeconds: CONFIG.leg2TimeoutSeconds,
    autoExecute: !isMonitorMode && CONFIG.autoExecute,
    autoMerge: CONFIG.autoMerge,
    debug: false, // TUI 接管日志
  });

  // ========== 事件监听 ==========

  sdk.dipArb.on('started', (market: DipArbMarketConfig) => {
    state.market.name = market.name;
    state.market.endTime = market.endTime;
    log(`{green-fg}Started:{/green-fg} ${market.name}`);
    arbLogMessage(`{cyan-fg}INFO{/cyan-fg} Market: ${market.slug}`);
  });

  sdk.dipArb.on('newRound', (event: DipArbNewRoundEvent) => {
    state.leg1 = { status: 'WAITING', side: 'NONE', price: 0 };
    state.leg2 = { status: 'WAITING', side: 'MONITORING', price: 0 };
    state.stats.rounds++;
    log(`{cyan-fg}New Round:{/cyan-fg} PTB=$${event.priceToBeat.toFixed(2)}`);
    render();
  });

  sdk.dipArb.on('signal', (signal: DipArbSignal) => {
    if (signal.type === 'leg1') {
      const s = signal as DipArbLeg1Signal;
      state.leg1.status = 'WAITING';
      state.leg1.side = s.dipSide;
      state.leg1.price = s.currentPrice;
      log(`{yellow-fg}Signal:{/yellow-fg} Leg1 ${s.dipSide} @ $${s.currentPrice.toFixed(4)} (-${(s.dropPercent * 100).toFixed(1)}%)`);
      arbLogMessage(`{yellow-fg}SIGNAL{/yellow-fg} Leg1 ${s.dipSide} dip detected`);
    } else {
      state.leg2.status = 'MONITORING';
      state.leg2.side = signal.hedgeSide;
      state.leg2.price = signal.currentPrice;
      log(`{yellow-fg}Signal:{/yellow-fg} Leg2 ${signal.hedgeSide} @ $${signal.currentPrice.toFixed(4)}`);
      arbLogMessage(`{yellow-fg}SIGNAL{/yellow-fg} Leg2 ${signal.hedgeSide} hedge ready`);
    }
    render();
  });

  sdk.dipArb.on('execution', (result: DipArbExecutionResult) => {
    if (result.success) {
      if (result.leg === 'leg1') {
        state.leg1.status = 'FILLED';
        state.leg1.price = result.price || 0;
        state.leg2.status = 'MONITORING';

        // 添加到持仓
        if (state.market.name && result.side) {
          state.positions.push({
            market: state.market.name,
            side: result.side === 'UP' ? 'Up' : 'Down',
            shares: result.shares || CONFIG.shares,
            entryPrice: result.price || 0,
            currentPrice: result.price || 0,
            pnl: 0,
            pnlPercent: 0,
          });
        }

        log(`{green-fg}Leg1 FILLED:{/green-fg} ${result.side} x${result.shares} @ $${result.price?.toFixed(4)}`);
        arbLogMessage(`{green-fg}EXEC{/green-fg} BUY ${result.side} ${result.shares} @ ${result.price?.toFixed(2)}`);
      } else if (result.leg === 'leg2') {
        state.leg2.status = 'FILLED';
        state.leg2.price = result.price || 0;

        // 添加到持仓
        if (state.market.name && result.side) {
          state.positions.push({
            market: state.market.name,
            side: result.side === 'UP' ? 'Up' : 'Down',
            shares: result.shares || CONFIG.shares,
            entryPrice: result.price || 0,
            currentPrice: result.price || 0,
            pnl: 0,
            pnlPercent: 0,
          });
        }

        log(`{green-fg}Leg2 FILLED:{/green-fg} ${result.side} x${result.shares} @ $${result.price?.toFixed(4)}`);
        arbLogMessage(`{green-fg}EXEC{/green-fg} BUY ${result.side} ${result.shares} @ ${result.price?.toFixed(2)}`);
      } else if (result.leg === 'merge') {
        log(`{magenta-fg}Merged:{/magenta-fg} ${result.shares} pairs`);
        arbLogMessage(`{magenta-fg}MERGE{/magenta-fg} ${result.shares} pairs → USDC`);
        // 清除已合并的持仓
        state.positions = [];
      }
    } else {
      log(`{red-fg}${result.leg} FAILED:{/red-fg} ${result.error}`);
      arbLogMessage(`{red-fg}ERROR{/red-fg} ${result.leg}: ${result.error}`);
    }
    render();
  });

  sdk.dipArb.on('roundComplete', (result: DipArbRoundResult) => {
    if (result.status === 'completed' && result.profit !== undefined) {
      state.stats.successful++;
      state.stats.profit += result.profit * (result.leg1?.shares || CONFIG.shares);
      log(`{green-fg}Round Complete:{/green-fg} +$${result.profit.toFixed(4)} (${((result.profitRate || 0) * 100).toFixed(2)}%)`);
      arbLogMessage(`{green-fg}PROFIT{/green-fg} $${result.profit.toFixed(4)} per share`);
    } else if (result.status === 'expired') {
      log(`{red-fg}Round Expired{/red-fg}`);
      arbLogMessage(`{red-fg}EXPIRED{/red-fg} Leg2 timeout`);
    }

    // 重置状态
    state.leg1 = { status: 'WAITING', side: 'NONE', price: 0 };
    state.leg2 = { status: 'WAITING', side: 'MONITORING', price: 0 };
    render();
  });

  sdk.dipArb.on('error', (error: Error) => {
    log(`{red-fg}Error:{/red-fg} ${error.message}`);
    arbLogMessage(`{red-fg}ERROR{/red-fg} ${error.message}`);
    render();
  });

  // ========== 价格更新 ==========
  // 通过 realtime service 获取价格
  const updatePrices = () => {
    const round = sdk.dipArb.getCurrentRound();
    if (!round) return;

    // 从 SDK 内部获取当前价格 (如果有公开方法)
    // 这里模拟价格变化，实际应该从 orderbook 获取
    const stats = sdk.dipArb.getStats();

    // 记录价格历史
    state.priceHistory.push({
      time: Date.now(),
      up: state.currentPrices.up,
      down: state.currentPrices.down,
    });

    // 限制历史长度
    if (state.priceHistory.length > 300) {
      state.priceHistory = state.priceHistory.slice(-300);
    }

    // 更新持仓 PnL
    state.positions.forEach(p => {
      p.currentPrice = p.side === 'Up' ? state.currentPrices.up : state.currentPrices.down;
      p.pnl = (p.currentPrice - p.entryPrice) * p.shares;
      p.pnlPercent = ((p.currentPrice - p.entryPrice) / p.entryPrice) * 100;
    });

    render();
  };

  // 定期更新
  setInterval(updatePrices, 1000);

  // ========== 启用自动轮转 ==========
  sdk.dipArb.enableAutoRotate({
    enabled: true,
    underlyings: [CONFIG.coin],
    duration: CONFIG.duration,
    autoSettle: true,
    settleStrategy: 'redeem',
    redeemWaitMinutes: 5,
  });

  log(`{cyan-fg}Auto-rotate:{/cyan-fg} ${CONFIG.coin} ${CONFIG.duration}`);

  // ========== 启动市场监控 ==========
  log(`{white-fg}Scanning markets...{/white-fg}`);
  const market = await sdk.dipArb.findAndStart({
    coin: CONFIG.coin,
    preferDuration: CONFIG.duration,
  });

  if (market) {
    state.market.name = market.name;
    state.market.endTime = market.endTime;
    log(`{green-fg}Monitoring:{/green-fg} ${market.slug}`);

    // 订阅 orderbook 更新以获取实时价格
    // 使用 mid-price (买卖价中间值) 而不是直接用 asks[0]
    sdk.realtime.subscribeMarkets([market.upTokenId, market.downTokenId], {
      onOrderbook: (book: any) => {
        const getMidPrice = (): number | null => {
          const ask = book.asks?.[0]?.price;
          const bid = book.bids?.[0]?.price;
          if (ask !== undefined && bid !== undefined) {
            return (parseFloat(ask) + parseFloat(bid)) / 2;
          }
          if (ask !== undefined) return parseFloat(ask);
          if (bid !== undefined) return parseFloat(bid);
          return null;
        };

        const midPrice = getMidPrice();
        if (midPrice === null) return;

        if (book.tokenId === market.upTokenId) {
          state.currentPrices.up = midPrice;
        } else if (book.tokenId === market.downTokenId) {
          state.currentPrices.down = midPrice;
        }
      },
    });
  } else {
    log(`{red-fg}No market found{/red-fg}`);
  }

  render();

  // ========== 键盘快捷键 ==========
  screen.key(['escape', 'q', 'C-c'], async () => {
    log('{yellow-fg}Shutting down...{/yellow-fg}');
    render();
    await sdk.dipArb.stop();
    sdk.stop();
    process.exit(0);
  });

  screen.key(['r'], () => {
    log('{cyan-fg}Refreshing...{/cyan-fg}');
    render();
  });

  // 初始渲染
  render();
}

// ========== 启动 ==========
main().catch((error) => {
  console.error('Failed to start:', error);
  process.exit(1);
});
