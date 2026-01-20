#!/usr/bin/env npx tsx
/**
 * Spread Arbitrage TUI Dashboard
 *
 * 双面板终端界面：
 * - 左侧：持仓信息
 * - 右侧：实时盘口报价
 * - 底部：日志
 *
 * 运行:
 *   pnpm exec tsx scripts/spread-arb-tui.ts
 *   pnpm exec tsx scripts/spread-arb-tui.ts --coins=BTC,ETH --size=20
 */

// ========== 文件日志系统 ==========
import * as fs from 'fs';
import * as path from 'path';

// 日志文件设置
const logsDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const logFile = path.join(logsDir, `spread-arb-${new Date().toISOString().slice(0, 10)}.log`);
const logStream = fs.createWriteStream(logFile, { flags: 'a' });

function writeLog(level: string, ...args: any[]): void {
  const timestamp = new Date().toISOString();
  const message = args.map(a => {
    if (a instanceof Error) return `${a.message}\n${a.stack}`;
    if (typeof a === 'object') {
      try { return JSON.stringify(a); } catch { return String(a); }
    }
    return String(a);
  }).join(' ');

  logStream.write(`[${timestamp}] [${level}] ${message}\n`);
}

// 全局日志函数
const fileLog = {
  info: (...args: any[]) => writeLog('INFO', ...args),
  warn: (...args: any[]) => writeLog('WARN', ...args),
  error: (...args: any[]) => writeLog('ERROR', ...args),
  debug: (...args: any[]) => writeLog('DEBUG', ...args),
  ws: (event: string, data?: any) => writeLog('WS', event, data || ''),
  trade: (event: string, data?: any) => writeLog('TRADE', event, data || ''),
  position: (event: string, data?: any) => writeLog('POSITION', event, data || ''),
};

// 抑制第三方库的 console 输出，防止污染 TUI，但记录到日志文件
const originalConsoleLog = console.log;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;
const suppressedPatterns = [
  'unsubscribing', 'onMessage error', 'disconnected code', 'subscribing',
  // 屏蔽服务器错误（不是用户问题）
  'Bad Gateway', '502', '500', 'Internal server error', 'DOCTYPE html',
  // 屏蔽 Cloudflare 错误
  'cloudflare', 'cf-error', 'cf-wrapper', 'cf-footer', '<div', '<span', '<script',
  '</div>', '</span>', '</script>', '</body>', '</html>', 'class="',
  'Ray ID', 'window._cf', 'addEventListener',
];

// 重要事件关键词 - 这些会被记录到日志
const importantPatterns = [
  'reconnect', 'disconnect', 'connect', 'error', 'Error', 'failed', 'Failed',
  'timeout', 'Timeout', 'PONG', 'PING', 'Watchdog', 'order', 'Order',
  'position', 'Position', 'trade', 'Trade', 'fill', 'Fill',
];

function shouldSuppress(args: any[]): boolean {
  const msg = args.map(a => String(a)).join(' ');
  return suppressedPatterns.some(p => msg.includes(p));
}

function isImportant(args: any[]): boolean {
  const msg = args.map(a => String(a)).join(' ');
  return importantPatterns.some(p => msg.includes(p));
}

console.log = (...args: any[]) => {
  // 记录重要事件到日志文件
  if (isImportant(args)) {
    fileLog.info(...args);
  }
  if (!shouldSuppress(args)) originalConsoleLog(...args);
};
console.error = (...args: any[]) => {
  // 所有错误都记录到日志文件
  fileLog.error(...args);
  if (!shouldSuppress(args)) originalConsoleError(...args);
};
console.warn = (...args: any[]) => {
  // 所有警告都记录到日志文件
  fileLog.warn(...args);
  if (!shouldSuppress(args)) originalConsoleWarn(...args);
};

// 启动日志
fileLog.info('='.repeat(60));
fileLog.info('Spread Arbitrage TUI Started');
fileLog.info(`Log file: ${logFile}`);
fileLog.info('='.repeat(60));

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const blessed = require('blessed');

import { PolymarketSDK, CTFClient } from '../src/index.js';
import type { DipArbMarketConfig } from '../src/services/dip-arb-types.js';
import { MIN_ORDER_VALUE_USDC } from '../src/services/trading-service.js';

// CTF Client for on-chain redemptions
let ctfClient: CTFClient | null = null;

// ========== 类型定义 ==========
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
  evaluating: boolean;  // Deprecated: use evaluationPromises Map instead
}

interface SpreadPosition {
  slug: string;
  coin: Coin;
  market: DipArbMarketConfig;
  upShares: number;
  downShares: number;
  upEntryPrice: number;
  downEntryPrice: number;
  upBase: number;
  downBase: number;
  upSlippage: number;
  downSlippage: number;
  upFee: number;
  downFee: number;
  upFeeRate: number;
  downFeeRate: number;
  totalCost: number;
  expectedReturn: number;
  expectedProfit: number;
  expectedProfitPct: number;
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

// ========== 参数解析 ==========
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

const config: SpreadConfig = {
  shareSize: Number(getArgValue('size')) || 25,
  minDepth: Number(getArgValue('depth')) || 20,
  entrySumCap: Number(getArgValue('cap')) || 0.99,
  minProfit: Number(getArgValue('profit')) || 0.01,
  slippageBuffer: Number(getArgValue('slippage')) || 0.005,
  feeBuffer: 0, // 不再使用固定费率，改用动态计算
  signalCooldownMs: 60_000,
  minMinutesLeft: Number(getArgValue('min-left')) || 2,
  exitMinutes: Number(getArgValue('exit')) || 1,
  maxExposure: Number(getArgValue('max-exposure')) || 500,
  maxPerTrade: Number(getArgValue('max-trade')) || 250,
  monitorOnly,
};

/**
 * Polymarket 15分钟市场动态手续费计算
 *
 * 手续费率基于价格，50% 时最高 (1.56%)，趋近 0% 或 100% 时趋近 0
 * 公式近似: feeRate = 1.56% * 4 * price * (1 - price)
 */
function calculateTakerFeeRate(price: number): number {
  if (price <= 0.01 || price >= 0.99) return 0;
  // 基于 Polymarket 的费率曲线
  const maxFeeRate = 0.0156; // 1.56% at 50%
  return maxFeeRate * 4 * price * (1 - price);
}

/**
 * 计算指定价格和数量的手续费 (USDC)
 */
function calculateTakerFee(price: number, shares: number): number {
  const feeRate = calculateTakerFeeRate(price);
  const tradeValue = price * shares;
  return tradeValue * feeRate;
}

// ========== 状态 ==========
// 每个币种监控两个市场：当前的 (current) 和下一个 (next)
const watchersByCoin = new Map<Coin, { current?: MarketWatcher; next?: MarketWatcher }>();
const positions = new Map<string, SpreadPosition>();
let unifiedSubscription: { unsubscribe: () => void } | null = null;
const tokenToWatcher = new Map<string, MarketWatcher>();

// ✅ FIX: 并发评估保护 - 使用 Map 跟踪正在进行的评估
const evaluationPromises = new Map<string, Promise<void>>();

// ✅ FIX: 定时器管理 - 存储所有定时器以便清理
const timers: Array<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>> = [];

// 账户状态
let walletBalance = 0;      // CLOB 可用余额
let redeemableBalance = 0;  // 待赎回金额
let totalPnL = 0;           // 总盈亏
let lastWsData = 0;         // 上次收到 WS 数据的时间

const newQuote = (): Quote => ({
  ask: 0, askSize: 0, bid: 0, bidSize: 0, updatedAt: 0,
});

// ========== TUI 界面 ==========
const screen = blessed.screen({
  smartCSR: true,
  title: 'Spread Arbitrage Dashboard',
  input: process.stdin,
  output: process.stdout,
  terminal: 'xterm-256color',
  fullUnicode: true,
});

// 连接状态
let wsConnected = false;

// 顶部标题
const header = blessed.box({
  parent: screen,
  top: 0,
  left: 0,
  width: '100%',
  height: 3,
  content: '',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'cyan' } },
});

function updateHeader() {
  const mode = config.monitorOnly ? '{yellow-fg}Monitor{/yellow-fg}' : '{green-fg}LIVE{/green-fg}';
  // 判断数据来源：10秒内有 WS 数据就显示 WS，否则显示 REST
  const wsActive = Date.now() - lastWsData < 10_000;
  const dataSource = wsActive
    ? '{green-fg}WS{/green-fg}'
    : '{yellow-fg}REST{/yellow-fg}';
  const connStatus = wsConnected ? '' : ' {red-fg}(断开){/red-fg}';
  header.setContent(`{center}{bold}{cyan-fg}Spread Arb{/cyan-fg}{/bold} | ${mode} | ${dataSource}${connStatus} | ${selectedCoins.join(',')} | Size:${config.shareSize}{/center}`);
}

// 上方：盘口面板（全宽）
const orderbookBox = blessed.box({
  parent: screen,
  top: 3,
  left: 0,
  width: '100%',
  height: '40%',
  label: ' Order Book ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'green' }, label: { fg: 'green' } },
});

// 左下：日志面板
const logBox = blessed.log({
  parent: screen,
  top: '40%+3',
  left: 0,
  width: '70%',
  height: '60%-3',
  label: ' Logs (Tab/Arrow) ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'green' } },  // 初始焦点在 Logs
  scrollable: true,
  alwaysScroll: true,
  mouse: true,
  keys: true,
  vi: true,
  scrollbar: { ch: '│', style: { bg: 'blue' } },
});

// 右下：持仓面板
const positionBox = blessed.box({
  parent: screen,
  top: '40%+3',
  left: '70%',
  width: '30%',
  height: '60%-3',
  label: ' Positions ',
  tags: true,
  border: { type: 'line' },
  style: { border: { fg: 'yellow' }, label: { fg: 'yellow' } },
  scrollable: true,
  alwaysScroll: true,
  mouse: true,
  keys: true,
  vi: true,
  scrollbar: {
    ch: '│',
    style: { bg: 'yellow' },
  },
});

// 聚焦到日志面板
let focusedPanel: 'logs' | 'positions' = 'logs';
logBox.focus();

// Tab 键切换焦点
screen.key(['tab'], () => {
  if (focusedPanel === 'logs') {
    positionBox.focus();
    focusedPanel = 'positions';
    logBox.style.border.fg = 'white';
    positionBox.style.border.fg = 'green';
  } else {
    logBox.focus();
    focusedPanel = 'logs';
    logBox.style.border.fg = 'green';
    positionBox.style.border.fg = 'yellow';
  }
  screen.render();
});

// 退出快捷键
screen.key(['escape', 'q', 'C-c'], () => {
  cleanup();
  process.exit(0);
});

// ========== 工具函数 ==========
function log(msg: string) {
  const time = new Date().toLocaleTimeString();
  logBox.log(`{gray-fg}[${time}]{/gray-fg} ${msg}`);
  screen.render();
}

function nowMinutesLeft(market: DipArbMarketConfig): number {
  return (market.endTime.getTime() - Date.now()) / 60000;
}

/**
 * 估算买入 UP+DOWN 的总成本（含滑点和动态手续费）
 */
function estimateCost(upAsk: number, downAsk: number): number {
  if (upAsk <= 0 || downAsk <= 0) return Infinity;

  // 滑点
  const upWithSlippage = upAsk * (1 + config.slippageBuffer);
  const downWithSlippage = downAsk * (1 + config.slippageBuffer);

  // 动态手续费（基于价格）
  const upFeeRate = calculateTakerFeeRate(upAsk);
  const downFeeRate = calculateTakerFeeRate(downAsk);

  const upCost = upWithSlippage * (1 + upFeeRate);
  const downCost = downWithSlippage * (1 + downFeeRate);

  return upCost + downCost;
}

/**
 * 获取详细的成本分解
 */
function getCostBreakdown(upAsk: number, downAsk: number, shares: number): {
  upBase: number;
  downBase: number;
  upSlippage: number;
  downSlippage: number;
  upFee: number;
  downFee: number;
  upFeeRate: number;
  downFeeRate: number;
  totalCost: number;
  expectedReturn: number;
  profit: number;
  profitPct: number;
} {
  const upBase = upAsk * shares;
  const downBase = downAsk * shares;

  const upSlippage = upBase * config.slippageBuffer;
  const downSlippage = downBase * config.slippageBuffer;

  const upFeeRate = calculateTakerFeeRate(upAsk);
  const downFeeRate = calculateTakerFeeRate(downAsk);
  const upFee = (upBase + upSlippage) * upFeeRate;
  const downFee = (downBase + downSlippage) * downFeeRate;

  const totalCost = upBase + downBase + upSlippage + downSlippage + upFee + downFee;
  const expectedReturn = shares; // $1 per share at settlement
  const profit = expectedReturn - totalCost;
  const profitPct = (profit / totalCost) * 100;

  return {
    upBase, downBase, upSlippage, downSlippage,
    upFee, downFee, upFeeRate, downFeeRate,
    totalCost, expectedReturn, profit, profitPct
  };
}

function totalExposure(): number {
  let sum = 0;
  for (const pos of positions.values()) sum += pos.totalCost;
  return sum;
}

function formatPrice(v: number): string {
  return v > 0 ? v.toFixed(4) : '-';
}

function formatSize(v: number): string {
  return v > 0 ? v.toFixed(0) : '-';
}

function formatAge(ms: number): string {
  if (ms <= 0) return '-';
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  return `${(sec / 60).toFixed(1)}m`;
}

// ========== 渲染函数 ==========
/**
 * 从 slug 提取市场时间段显示 (简短格式)
 * slug 格式: btc-updown-15m-1767973500 (结束时间戳)
 */
function formatMarketTime(slug: string, endTime: Date): string {
  // 尝试从 slug 提取时间戳
  const match = slug.match(/(\d{10})$/);
  if (match) {
    const endTs = parseInt(match[1]) * 1000;
    const startTs = endTs - 15 * 60 * 1000;
    const start = new Date(startTs);
    const end = new Date(endTs);
    // 简短格式: "7:45-8:00"
    const fmt = (d: Date) => {
      const h = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/New_York' });
      return h.replace(' AM', '').replace(' PM', 'p');
    };
    return `${fmt(start)}-${fmt(end)}`;
  }
  const start = new Date(endTime.getTime() - 15 * 60 * 1000);
  const fmt = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: false });
  return `${fmt(start)}-${fmt(endTime)}`;
}

function renderPositions() {
  let content = '';

  // ===== Account Summary =====
  content += `{bold}{white-fg}Account{/white-fg}{/bold}\n`;
  content += `Balance: {green-fg}$${walletBalance.toFixed(2)}{/green-fg}\n`;
  if (redeemableBalance > 0) {
    content += `Redeem: {yellow-fg}$${redeemableBalance.toFixed(2)}{/yellow-fg}\n`;
  }
  content += `Exposure: $${totalExposure().toFixed(0)}/$${config.maxExposure}\n`;
  content += `{gray-fg}────────────────────{/gray-fg}\n`;

  // ===== Positions =====
  if (positions.size === 0) {
    content += '{gray-fg}No positions{/gray-fg}\n';
  } else {
    content += `{bold}{white-fg}Positions (${positions.size}){/white-fg}{/bold}\n`;

    // Calculate total expected profit
    let totalExpectedProfit = 0;

    for (const pos of positions.values()) {
      const mLeft = nowMinutesLeft(pos.market);
      const marketTime = formatMarketTime(pos.slug, pos.market.endTime);
      totalExpectedProfit += pos.expectedProfit;

      // 第一行：币种 时间 倒计时
      const mLeftColor = mLeft < 2 ? 'red' : mLeft < 5 ? 'yellow' : 'green';
      content += `{yellow-fg}${pos.coin}{/yellow-fg} ${marketTime} {${mLeftColor}-fg}${mLeft.toFixed(0)}m{/${mLeftColor}-fg}\n`;

      // 第二行：成本 → 利润
      const profitColor = pos.expectedProfit >= 0 ? 'green' : 'red';
      const profitSign = pos.expectedProfit >= 0 ? '+' : '';
      content += `  $${pos.totalCost.toFixed(2)} → {${profitColor}-fg}${profitSign}${pos.expectedProfit.toFixed(2)}{/${profitColor}-fg}\n`;
    }

    // 总计
    content += `{gray-fg}────────────────────{/gray-fg}\n`;
    const totalColor = totalExpectedProfit >= 0 ? 'green' : 'red';
    const totalSign = totalExpectedProfit >= 0 ? '+' : '';
    content += `预期: {${totalColor}-fg}${totalSign}$${totalExpectedProfit.toFixed(2)}{/${totalColor}-fg}\n`;
  }

  positionBox.setContent(content);
}

function renderWatcherLine(w: MarketWatcher | undefined, coin: string, label: string): string {
  const now = Date.now();

  if (!w) {
    return `{gray-fg}${coin.padEnd(4)} ${label.padEnd(4)} -      -           -       -    0.00%  0.0%  IDLE{/gray-fg}\n`;
  }

  const mLeft = nowMinutesLeft(w.market);
  const lastUpdate = Math.max(w.up.updatedAt, w.down.updatedAt);
  const age = lastUpdate > 0 ? now - lastUpdate : 0;
  const hasQuotes = w.up.ask > 0 && w.down.ask > 0;
  const cost = hasQuotes ? estimateCost(w.up.ask, w.down.ask) : 0;
  const profit = hasQuotes ? (1 - cost) * 100 : 0;
  const minDepth = Math.min(w.up.askSize, w.down.askSize);

  // 动态手续费率
  const upFeeRate = hasQuotes ? calculateTakerFeeRate(w.up.ask) * 100 : 0;
  const downFeeRate = hasQuotes ? calculateTakerFeeRate(w.down.ask) * 100 : 0;
  const avgFeeRate = (upFeeRate + downFeeRate) / 2;

  // 状态判断
  let status = '';
  let statusColor = 'gray';

  if (positions.has(w.market.slug)) {
    status = 'OPEN';
    statusColor = 'yellow';
  } else if (mLeft < config.minMinutesLeft) {
    status = 'ENDING';
    statusColor = 'red';
  } else if (!hasQuotes) {
    status = 'NO DATA';
    statusColor = 'red';
  } else if (minDepth < config.minDepth) {
    status = 'LOW LIQ';
    statusColor = 'red';
  } else if (profit >= config.minProfit * 100) {
    status = 'READY!';
    statusColor = 'green';
  } else {
    status = 'WAIT';
    statusColor = 'white';
  }

  // 价格颜色
  const profitColor = profit > 0 ? 'green' : 'red';
  const ageColor = age < 5000 ? 'green' : age < 30000 ? 'yellow' : 'red';

  let content = '';
  content += `{white-fg}${coin.padEnd(4)}{/white-fg} `;
  content += `{cyan-fg}${label.padEnd(4)}{/cyan-fg} `;
  content += `${mLeft.toFixed(1).padStart(5)}m  `;
  content += `${formatPrice(w.up.ask).padStart(6)}  `;
  content += `${formatPrice(w.down.ask).padStart(6)}  `;
  content += `${cost > 0 ? cost.toFixed(3) : '-'.padStart(5)}  `;
  content += `{${profitColor}-fg}${profit.toFixed(1).padStart(5)}%{/${profitColor}-fg}  `;
  content += `{gray-fg}${avgFeeRate.toFixed(1)}%{/gray-fg}  `;
  content += `{${statusColor}-fg}${status}{/${statusColor}-fg}  `;
  content += `{${ageColor}-fg}${formatAge(age)}{/${ageColor}-fg}\n`;

  return content;
}

function renderOrderbook() {
  let content = '';

  // 表头
  content += '{bold}Coin Slot  mLeft   UP Ask  DN Ask   Cost   Profit  Fee   Status  Age{/bold}\n';
  content += '{gray-fg}───────────────────────────────────────────────────────────────────────{/gray-fg}\n';

  for (const coin of selectedCoins) {
    const slots = watchersByCoin.get(coin);

    if (!slots) {
      content += `{gray-fg}${coin.padEnd(4)} -      idle{/gray-fg}\n`;
      continue;
    }

    // 当前市场 (优先)
    content += renderWatcherLine(slots.current, coin, 'NOW');
    // 下一个市场
    content += renderWatcherLine(slots.next, coin, 'NEXT');
  }

  orderbookBox.setContent(content);
}

function render() {
  updateHeader();
  renderPositions();
  renderOrderbook();
  screen.render();
}

// ========== 业务逻辑 ==========
let sdk: PolymarketSDK;

async function handleOrderbook(watcher: MarketWatcher, book: any) {
  const bookId = book.assetId || book.tokenId || book.asset_id;
  const quote = bookId === watcher.market.upTokenId ? watcher.up : watcher.down;
  if (book.asks?.[0]) {
    quote.ask = parseFloat(book.asks[0].price);
    quote.askSize = parseFloat(book.asks[0].size);
  }
  if (book.bids?.[0]) {
    quote.bid = parseFloat(book.bids[0].price);
    quote.bidSize = parseFloat(book.bids[0].size);
  }
  quote.updatedAt = Date.now();

  // 实时渲染
  render();

  // ✅ FIX: 使用 Promise Map 防止并发评估
  const marketKey = watcher.market.slug;
  if (evaluationPromises.has(marketKey)) {
    // 已有评估在进行中，跳过
    return;
  }

  // 创建评估 Promise 并存储
  const evaluationPromise = evaluateOpportunity(watcher)
    .catch(e => log(`{red-fg}[${watcher.coin}] Error: ${e.message}{/red-fg}`))
    .finally(() => {
      // 评估完成，从 Map 中移除
      evaluationPromises.delete(marketKey);
    });

  evaluationPromises.set(marketKey, evaluationPromise);
  await evaluationPromise;
}

async function evaluateOpportunity(watcher: MarketWatcher) {
  if (positions.has(watcher.market.slug)) return;

  const mLeft = nowMinutesLeft(watcher.market);
  if (mLeft < config.minMinutesLeft) return;
  if (Date.now() - watcher.lastSignal < config.signalCooldownMs) return;
  if (watcher.up.ask === 0 || watcher.down.ask === 0) return;
  if (watcher.up.askSize < config.minDepth || watcher.down.askSize < config.minDepth) return;

  const cost = estimateCost(watcher.up.ask, watcher.down.ask);
  const profit = 1 - cost;

  if (profit < config.minProfit) return;
  if (cost > config.entrySumCap) return;

  const notional = cost * config.shareSize;
  if (notional < MIN_ORDER_VALUE_USDC) return;
  if (notional > config.maxPerTrade) return;
  if (totalExposure() + notional > config.maxExposure) return;

  watcher.lastSignal = Date.now();

  // 获取详细成本分解（含动态手续费）
  const breakdown = getCostBreakdown(watcher.up.ask, watcher.down.ask, config.shareSize);

  log(`{green-fg}[${watcher.coin}] OPPORTUNITY! Profit=${breakdown.profitPct.toFixed(2)}%{/green-fg}`);
  log(`{green-fg}  UP: ${config.shareSize} @ $${watcher.up.ask.toFixed(4)} (fee ${(breakdown.upFeeRate * 100).toFixed(2)}%) = $${(breakdown.upBase + breakdown.upSlippage + breakdown.upFee).toFixed(2)}{/green-fg}`);
  log(`{green-fg}  DOWN: ${config.shareSize} @ $${watcher.down.ask.toFixed(4)} (fee ${(breakdown.downFeeRate * 100).toFixed(2)}%) = $${(breakdown.downBase + breakdown.downSlippage + breakdown.downFee).toFixed(2)}{/green-fg}`);
  log(`{green-fg}  Total: $${breakdown.totalCost.toFixed(2)} → $${breakdown.expectedReturn.toFixed(2)} = +$${breakdown.profit.toFixed(2)}{/green-fg}`);

  if (config.monitorOnly) {
    // 监控模式：模拟开仓
    positions.set(watcher.market.slug, {
      slug: watcher.market.slug,
      coin: watcher.coin,
      market: watcher.market,
      upShares: config.shareSize,
      downShares: config.shareSize,
      upEntryPrice: watcher.up.ask,
      downEntryPrice: watcher.down.ask,
      upBase: breakdown.upBase,
      downBase: breakdown.downBase,
      upSlippage: breakdown.upSlippage,
      downSlippage: breakdown.downSlippage,
      upFee: breakdown.upFee,
      downFee: breakdown.downFee,
      upFeeRate: breakdown.upFeeRate,
      downFeeRate: breakdown.downFeeRate,
      totalCost: breakdown.totalCost,
      expectedReturn: breakdown.expectedReturn,
      expectedProfit: breakdown.profit,
      expectedProfitPct: breakdown.profitPct,
      shares: config.shareSize,
      openedAt: Date.now(),
    });
    log(`{yellow-fg}[${watcher.coin}] [SIM] Position opened{/yellow-fg}`);
    render();
  } else {
    // 实盘模式：执行真实订单
    log(`{cyan-fg}[${watcher.coin}] Executing LIVE orders...{/cyan-fg}`);

    // 验证 token IDs 都存在
    if (!watcher.market.upTokenId || !watcher.market.downTokenId) {
      log(`{red-fg}[${watcher.coin}] ERROR: Missing token IDs!{/red-fg}`);
      log(`{red-fg}  UP: ${watcher.market.upTokenId || 'MISSING'}{/red-fg}`);
      log(`{red-fg}  DOWN: ${watcher.market.downTokenId || 'MISSING'}{/red-fg}`);
      return;
    }

    // 加入滑点缓冲的限价
    const upLimitPrice = Math.min(watcher.up.ask * (1 + config.slippageBuffer), 0.99);
    const downLimitPrice = Math.min(watcher.down.ask * (1 + config.slippageBuffer), 0.99);

    try {
      // 获取 tick size 并调整价格
      const upTickSize = await sdk.tradingService.getTickSize(watcher.market.upTokenId);
      const downTickSize = await sdk.tradingService.getTickSize(watcher.market.downTokenId);

      const upTick = parseFloat(upTickSize);
      const downTick = parseFloat(downTickSize);

      // ✅ FIX: Validate tick sizes
      if (isNaN(upTick) || upTick <= 0 || isNaN(downTick) || downTick <= 0) {
        log(`{red-fg}[${watcher.coin}] ERROR: Invalid tick size! UP=${upTickSize}, DOWN=${downTickSize}{/red-fg}`);
        return;
      }

      // 按 tick size 向上取整（确保能成交），并确保不超过 0.99
      // ✅ FIX: Use Math.min to cap at 0.99
      const upPrice = Math.min(Math.ceil(upLimitPrice / upTick) * upTick, 0.99);
      const downPrice = Math.min(Math.ceil(downLimitPrice / downTick) * downTick, 0.99);

      // ✅ FIX: Verify prices are valid
      if (upPrice <= 0 || downPrice <= 0 || upPrice + downPrice >= 1.0) {
        log(`{red-fg}[${watcher.coin}] ERROR: Invalid prices after rounding! UP=${upPrice.toFixed(4)}, DOWN=${downPrice.toFixed(4)}{/red-fg}`);
        return;
      }

      log(`{gray-fg}[${watcher.coin}] Placing UP order: ${config.shareSize} @ $${upPrice.toFixed(4)} (tick=${upTick}){/gray-fg}`);
      log(`{gray-fg}[${watcher.coin}] Placing DOWN order: ${config.shareSize} @ $${downPrice.toFixed(4)} (tick=${downTick}){/gray-fg}`);
      fileLog.trade(`[${watcher.coin}] Opening spread`, {
        market: watcher.market.slug,
        upPrice, downPrice, shareSize: config.shareSize,
      });

      const [upResult, downResult] = await Promise.all([
        sdk.tradingService.createLimitOrder({
          tokenId: watcher.market.upTokenId,
          side: 'BUY',
          price: upPrice,
          size: config.shareSize,
        }).catch((e: any) => ({ success: false, errorMsg: `Exception: ${e.message}` })),
        sdk.tradingService.createLimitOrder({
          tokenId: watcher.market.downTokenId,
          side: 'BUY',
          price: downPrice,
          size: config.shareSize,
        }).catch((e: any) => ({ success: false, errorMsg: `Exception: ${e.message}` })),
      ]);

      // 详细记录订单结果
      const formatResult = (r: any, label: string) => {
        if (!r) return 'null result';
        if (r.success) return `OK (${r.orderId || r.transactionHashes?.[0]?.slice(0, 10) || 'filled'})`;
        // 尝试多种错误字段
        const err = r.errorMsg || r.error || r.message || r.data?.error || '';
        if (err) return err;
        return `Failed: ${JSON.stringify(r)}`;
      };
      const upStatus = formatResult(upResult, 'UP');
      const downStatus = formatResult(downResult, 'DOWN');
      log(`{gray-fg}[${watcher.coin}] UP order: ${upStatus}{/gray-fg}`);
      log(`{gray-fg}[${watcher.coin}] DOWN order: ${downStatus}{/gray-fg}`);

      if (upResult?.success && downResult?.success) {
        positions.set(watcher.market.slug, {
          slug: watcher.market.slug,
          coin: watcher.coin,
          market: watcher.market,
          upShares: config.shareSize,
          downShares: config.shareSize,
          upEntryPrice: upLimitPrice,
          downEntryPrice: downLimitPrice,
          upBase: breakdown.upBase,
          downBase: breakdown.downBase,
          upSlippage: breakdown.upSlippage,
          downSlippage: breakdown.downSlippage,
          upFee: breakdown.upFee,
          downFee: breakdown.downFee,
          upFeeRate: breakdown.upFeeRate,
          downFeeRate: breakdown.downFeeRate,
          totalCost: breakdown.totalCost,
          expectedReturn: breakdown.expectedReturn,
          expectedProfit: breakdown.profit,
          expectedProfitPct: breakdown.profitPct,
          shares: config.shareSize,
          openedAt: Date.now(),
        });
        log(`{green-fg}[${watcher.coin}] LIVE position opened!{/green-fg}`);
        fileLog.position(`[${watcher.coin}] Position opened`, {
          market: watcher.market.slug,
          upShares: config.shareSize,
          downShares: config.shareSize,
          totalCost: breakdown.totalCost,
          expectedProfit: breakdown.profit,
        });
        render();
      } else {
        // ✅ FIX: 改进部分失败处理逻辑
        if (upResult?.success && !downResult?.success) {
          log(`{red-fg}[${watcher.coin}] ⚠️ CRITICAL: Only UP filled! DOWN failed!{/red-fg}`);
          fileLog.error(`[${watcher.coin}] CRITICAL: Only UP filled!`, { upResult, downResult });
          log(`{red-fg}[${watcher.coin}] DOWN error: ${downResult?.errorMsg || JSON.stringify(downResult)}{/red-fg}`);

          // ✅ FIX: 使用市价单紧急止损，更可能成交
          log(`{yellow-fg}[${watcher.coin}] Attempting MARKET SELL of UP position...{/yellow-fg}`);

          let recoverySuccess = false;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              // 使用市价单，确保成交
              const sellAmount = config.shareSize * upPrice * 0.95; // 预估卖出金额（保守估计）
              const sellResult = await sdk.tradingService.createMarketOrder({
                tokenId: watcher.market.upTokenId,
                side: 'SELL',
                amount: sellAmount,
              });

              if (sellResult?.success) {
                log(`{green-fg}[${watcher.coin}] ✅ Recovered: Sold UP position at market{/green-fg}`);
                fileLog.trade(`[${watcher.coin}] Recovery successful`, { sellResult });
                recoverySuccess = true;
                break;
              } else {
                log(`{yellow-fg}[${watcher.coin}] Recovery attempt ${attempt + 1} failed: ${sellResult?.errorMsg}{/yellow-fg}`);
              }
            } catch (e: any) {
              log(`{yellow-fg}[${watcher.coin}] Recovery attempt ${attempt + 1} error: ${e.message}{/yellow-fg}`);
            }

            // 短暂等待后重试
            if (attempt < 1) await new Promise(r => setTimeout(r, 1000));
          }

          if (!recoverySuccess) {
            // ✅ FIX: 记录单边持仓以便手动处理
            log(`{red-fg}[${watcher.coin}] ❌ UNRECOVERED: Manual intervention required!{/red-fg}`);
            positions.set(`${watcher.market.slug}-UNHEDGED-UP`, {
              slug: watcher.market.slug,
              coin: watcher.coin,
              market: watcher.market,
              upShares: config.shareSize,
              downShares: 0,
              upEntryPrice: upPrice,
              downEntryPrice: 0,
              upBase: breakdown.upBase,
              downBase: 0,
              upSlippage: breakdown.upSlippage,
              downSlippage: 0,
              upFee: breakdown.upFee,
              downFee: 0,
              upFeeRate: breakdown.upFeeRate,
              downFeeRate: 0,
              totalCost: breakdown.upBase + breakdown.upSlippage + breakdown.upFee,
              expectedReturn: 0, // 未对冲，无确定收益
              expectedProfit: -(breakdown.upBase + breakdown.upSlippage + breakdown.upFee), // 潜在损失
              expectedProfitPct: -100,
              shares: config.shareSize,
              openedAt: Date.now(),
            });
            render();
          }
        } else if (!upResult?.success && downResult?.success) {
          log(`{red-fg}[${watcher.coin}] ⚠️ CRITICAL: Only DOWN filled! UP failed!{/red-fg}`);
          fileLog.error(`[${watcher.coin}] CRITICAL: Only DOWN filled!`, { upResult, downResult });
          log(`{red-fg}[${watcher.coin}] UP error: ${upResult?.errorMsg || JSON.stringify(upResult)}{/red-fg}`);

          // ✅ FIX: 使用市价单紧急止损
          log(`{yellow-fg}[${watcher.coin}] Attempting MARKET SELL of DOWN position...{/yellow-fg}`);

          let recoverySuccess = false;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const sellAmount = config.shareSize * downPrice * 0.95;
              const sellResult = await sdk.tradingService.createMarketOrder({
                tokenId: watcher.market.downTokenId,
                side: 'SELL',
                amount: sellAmount,
              });

              if (sellResult?.success) {
                log(`{green-fg}[${watcher.coin}] ✅ Recovered: Sold DOWN position at market{/green-fg}`);
                fileLog.trade(`[${watcher.coin}] Recovery successful`, { sellResult });
                recoverySuccess = true;
                break;
              } else {
                log(`{yellow-fg}[${watcher.coin}] Recovery attempt ${attempt + 1} failed: ${sellResult?.errorMsg}{/yellow-fg}`);
              }
            } catch (e: any) {
              log(`{yellow-fg}[${watcher.coin}] Recovery attempt ${attempt + 1} error: ${e.message}{/yellow-fg}`);
            }

            if (attempt < 1) await new Promise(r => setTimeout(r, 1000));
          }

          if (!recoverySuccess) {
            // ✅ FIX: 记录单边持仓
            log(`{red-fg}[${watcher.coin}] ❌ UNRECOVERED: Manual intervention required!{/red-fg}`);
            positions.set(`${watcher.market.slug}-UNHEDGED-DOWN`, {
              slug: watcher.market.slug,
              coin: watcher.coin,
              market: watcher.market,
              upShares: 0,
              downShares: config.shareSize,
              upEntryPrice: 0,
              downEntryPrice: downPrice,
              upBase: 0,
              downBase: breakdown.downBase,
              upSlippage: 0,
              downSlippage: breakdown.downSlippage,
              upFee: 0,
              downFee: breakdown.downFee,
              upFeeRate: 0,
              downFeeRate: breakdown.downFeeRate,
              totalCost: breakdown.downBase + breakdown.downSlippage + breakdown.downFee,
              expectedReturn: 0,
              expectedProfit: -(breakdown.downBase + breakdown.downSlippage + breakdown.downFee),
              expectedProfitPct: -100,
              shares: config.shareSize,
              openedAt: Date.now(),
            });
            render();
          }
        } else {
          log(`{red-fg}[${watcher.coin}] Both orders failed - check authorization!{/red-fg}`);
          fileLog.error(`[${watcher.coin}] Both orders failed`, { upResult, downResult });
          log(`{red-fg}[${watcher.coin}] UP: ${upResult?.errorMsg || JSON.stringify(upResult)}{/red-fg}`);
          log(`{red-fg}[${watcher.coin}] DOWN: ${downResult?.errorMsg || JSON.stringify(downResult)}{/red-fg}`);
        }
      }
    } catch (e: any) {
      log(`{red-fg}[${watcher.coin}] Order execution error: ${e.message}{/red-fg}`);
      fileLog.error(`[${watcher.coin}] Order execution error`, e);
    }
  }
}

/**
 * 加载现有的 15 分钟市场持仓
 */
async function loadExistingPositions() {
  const wallet = sdk.tradingService['wallet'] as { address: string };
  const address = wallet.address;

  log(`{gray-fg}Querying positions for ${address.slice(0, 10)}...{/gray-fg}`);

  // 查询所有持仓
  const allPositions = await sdk.wallets.getWalletPositions(address);

  log(`{gray-fg}Total positions: ${allPositions.length}{/gray-fg}`);

  // 筛选 15 分钟市场
  const updownPositions = allPositions.filter(p => {
    // 检查多种可能的字段名
    const pos = p as any;
    const title = pos.title || pos.question || pos.market?.question || '';
    const slug = pos.slug || pos.market?.slug || pos.marketSlug || '';

    // 15分钟市场通常包含 "updown-15m" 或 "15 minute" 或时间戳格式
    const is15m = slug.includes('updown-15m') ||
                  slug.includes('-15m-') ||
                  title.toLowerCase().includes('15 minute') ||
                  /\d{10}$/.test(slug); // 以时间戳结尾

    if (p.size > 0 && is15m) {
      log(`{gray-fg}  Found: ${slug || title} (${p.size} shares){/gray-fg}`);
    }

    return is15m && p.size > 0;
  });

  if (updownPositions.length === 0) {
    log('{gray-fg}No existing 15m positions found{/gray-fg}');
    return;
  }

  log(`{cyan-fg}Found ${updownPositions.length} 15m positions{/cyan-fg}`);

  // 按 conditionId 分组（同一市场的 UP 和 DOWN）
  const byCondition = new Map<string, any[]>();
  for (const pos of updownPositions) {
    const key = pos.conditionId;
    if (!byCondition.has(key)) {
      byCondition.set(key, []);
    }
    byCondition.get(key)!.push(pos);
  }

  // 创建 SpreadPosition
  for (const [conditionId, posGroup] of byCondition.entries()) {
    // 找 UP 和 DOWN (检查多种可能的标识)
    const upPos = posGroup.find(p =>
      p.outcome === 'Yes' ||
      p.outcome === 'Up' ||
      p.outcomeIndex === 0 ||
      (p as any).title?.toLowerCase().includes('up')
    );
    const downPos = posGroup.find(p =>
      p.outcome === 'No' ||
      p.outcome === 'Down' ||
      p.outcomeIndex === 1 ||
      (p as any).title?.toLowerCase().includes('down')
    );

    if (!upPos && !downPos) continue;

    const market = (upPos || downPos) as any;
    const slug = market.slug || market.market?.slug || market.marketSlug || conditionId;

    // 估算市场信息
    const coin = (['BTC', 'ETH', 'SOL', 'XRP'].find(c =>
      slug.toUpperCase().includes(c)
    ) || 'UNK') as Coin;

    // 创建简化的持仓记录
    const upShares = upPos?.size || 0;
    const downShares = downPos?.size || 0;
    const upPrice = upPos?.avgPrice || 0;
    const downPrice = downPos?.avgPrice || 0;

    const totalCost = upShares * upPrice + downShares * downPrice;
    const expectedReturn = Math.min(upShares, downShares);
    const profit = expectedReturn - totalCost;

    positions.set(slug, {
      slug,
      coin,
      market: {
        slug,
        conditionId,
        upTokenId: upPos?.asset || '',
        downTokenId: downPos?.asset || '',
        endTime: new Date(Date.now() + 15 * 60 * 1000), // 估算
        duration: '15m',
      } as any,
      upShares,
      downShares,
      upEntryPrice: upPrice,
      downEntryPrice: downPrice,
      upBase: upShares * upPrice,
      downBase: downShares * downPrice,
      upSlippage: 0,
      downSlippage: 0,
      upFee: 0,
      downFee: 0,
      upFeeRate: 0,
      downFeeRate: 0,
      totalCost,
      expectedReturn,
      expectedProfit: profit,
      expectedProfitPct: totalCost > 0 ? (profit / totalCost) * 100 : 0,
      shares: Math.min(upShares, downShares),
      openedAt: Date.now(),
    });

    log(`{yellow-fg}[${coin}] Loaded: ${upShares} UP @ $${upPrice.toFixed(2)}, ${downShares} DOWN @ $${downPrice.toFixed(2)}{/yellow-fg}`);
  }

  render();
}

/**
 * 自动赎回已结算的持仓
 */
let isRedeeming = false;
const redeemedConditions = new Set<string>(); // 记录已赎回的 conditionId，避免重复

async function autoRedeemSettledPositions() {
  if (!ctfClient || config.monitorOnly || isRedeeming) return;

  isRedeeming = true;
  try {
    const wallet = sdk.tradingService['wallet'] as { address: string };
    const address = wallet.address;

    // 获取所有持仓
    const allPositions = await sdk.wallets.getWalletPositions(address);

    // 筛选出已结算且有余额的 15 分钟市场持仓
    const toRedeem: { conditionId: string; positions: any[] }[] = [];
    const byCondition = new Map<string, any[]>();

    for (const pos of allPositions) {
      if (pos.size <= 0) continue;

      const p = pos as any;
      const slug = p.slug || p.market?.slug || '';
      const is15m = slug.includes('updown-15m') || slug.includes('-15m-') || /\d{10}$/.test(slug);
      if (!is15m) continue;

      // 检查是否已结算 (curPrice = 0 或 1)
      const price = p.curPrice ?? -1;
      if (price !== 0 && price !== 1) continue;

      const key = pos.conditionId;
      if (!byCondition.has(key)) {
        byCondition.set(key, []);
      }
      byCondition.get(key)!.push(pos);
    }

    // 尝试赎回每个已结算的市场
    for (const [conditionId, posGroup] of byCondition.entries()) {
      // 跳过已经赎回过的
      if (redeemedConditions.has(conditionId)) continue;

      const resolution = await ctfClient.getMarketResolution(conditionId);
      if (!resolution.isResolved) continue;

      // 找到 YES/UP 和 NO/DOWN 的 token IDs
      let yesTokenId: string | undefined;
      let noTokenId: string | undefined;

      for (const p of posGroup) {
        const outcome = (p.outcome || '').toLowerCase();
        if (outcome === 'yes' || outcome === 'up') {
          yesTokenId = p.asset;
        } else if (outcome === 'no' || outcome === 'down') {
          noTokenId = p.asset;
        }
      }

      if (!yesTokenId && !noTokenId) continue;

      const pos0 = posGroup[0] as any;
      const slug = pos0.slug || pos0.market?.slug || conditionId.slice(0, 20);

      try {
        log(`{yellow-fg}[Redeem] Redeeming ${slug}...{/yellow-fg}`);

        const result = await ctfClient.redeemByTokenIds(conditionId, {
          yesTokenId: yesTokenId || noTokenId!,
          noTokenId: noTokenId || yesTokenId!,
        });

        if (result.success) {
          log(`{green-fg}[Redeem] OK: +$${result.usdcReceived} USDC{/green-fg}`);

          // 记录已赎回，避免重复
          redeemedConditions.add(conditionId);

          // 从持仓列表移除已赎回的 (positions 是 Map)
          for (const [slug, pos] of positions.entries()) {
            if (pos.market.conditionId === conditionId) {
              positions.delete(slug);
              break;
            }
          }
        }
      } catch (e: any) {
        // "No tokens to redeem" 说明已经被赎回了，标记并跳过
        if (e.message?.includes('No') || e.message?.includes('tokens')) {
          redeemedConditions.add(conditionId);
        } else {
          log(`{red-fg}[Redeem] Failed: ${e.message}{/red-fg}`);
        }
      }
    }
  } catch (e: any) {
    // ✅ FIX: 记录错误而非静默处理
    fileLog.error('[autoRedeemSettledPositions] Error:', e instanceof Error ? e.message : String(e));
  } finally {
    isRedeeming = false;
  }
}

/**
 * 刷新账户余额和待赎回金额
 */
async function refreshAccountBalance() {
  if (config.monitorOnly) return;

  try {
    // 刷新 CLOB 余额
    const { balance } = await sdk.tradingService.getBalanceAllowance('COLLATERAL');
    walletBalance = parseFloat(balance) / 1e6;

    // 计算待赎回金额（已结算但未赎回的持仓）
    const wallet = sdk.tradingService['wallet'] as { address: string };
    const allPositions = await sdk.wallets.getWalletPositions(wallet.address);

    let pendingRedeem = 0;
    for (const pos of allPositions) {
      if (pos.size <= 0) continue;
      const p = pos as any;
      const slug = p.slug || p.market?.slug || '';
      const is15m = slug.includes('updown-15m') || slug.includes('-15m-') || /\d{10}$/.test(slug);
      if (!is15m) continue;

      // curPrice = 1 表示胜出，可赎回
      if (p.curPrice === 1) {
        pendingRedeem += pos.size;  // 每 share 可赎回 $1
      }
    }
    redeemableBalance = pendingRedeem;

    render();
  } catch (e: any) {
    // ✅ FIX: 记录错误而非静默处理
    fileLog.error('[refreshAccountBalance] Error:', e instanceof Error ? e.message : String(e));
  }
}

async function refreshMarkets() {
  let needsResubscribe = false;

  for (const coin of selectedCoins) {
    let slots = watchersByCoin.get(coin);
    if (!slots) {
      slots = {};
      watchersByCoin.set(coin, slots);
    }

    // 检查当前市场是否还有效
    if (slots.current) {
      const mLeft = nowMinutesLeft(slots.current.market);
      if (mLeft < config.minMinutesLeft) {
        log(`{gray-fg}[${coin}] Current market ending{/gray-fg}`);
        tokenToWatcher.delete(slots.current.market.upTokenId);
        tokenToWatcher.delete(slots.current.market.downTokenId);

        // 将 next 提升为 current
        if (slots.next) {
          slots.current = slots.next;
          slots.next = undefined;
          log(`{cyan-fg}[${coin}] Promoted NEXT → NOW{/cyan-fg}`);
        } else {
          slots.current = undefined;
        }
        needsResubscribe = true;
      }
    }

    // 扫描可用市场
    try {
      const markets = await sdk.dipArb.scanUpcomingMarkets({
        coin,
        duration: '15m',
        minMinutesUntilEnd: 3,
        maxMinutesUntilEnd: 30,
        limit: 5,
      });

      // 过滤掉已有持仓的市场
      const available = markets.filter(m => !positions.has(m.slug));

      // 按结束时间排序
      available.sort((a, b) => a.endTime.getTime() - b.endTime.getTime());

      // 填充 current (最早结束的)
      if (!slots.current && available.length > 0) {
        const market = available[0];
        slots.current = {
          coin,
          market,
          up: newQuote(),
          down: newQuote(),
          lastSignal: 0,
          evaluating: false,
        };
        needsResubscribe = true;
        log(`{cyan-fg}[${coin}] NOW: ${market.slug.split('-').slice(-1)[0]}{/cyan-fg}`);
      }

      // 填充 next (下一个结束的，跳过 current)
      const currentSlug = slots.current?.market.slug;
      const nextMarket = available.find(m => m.slug !== currentSlug);
      if (!slots.next && nextMarket) {
        slots.next = {
          coin,
          market: nextMarket,
          up: newQuote(),
          down: newQuote(),
          lastSignal: 0,
          evaluating: false,
        };
        needsResubscribe = true;
        log(`{cyan-fg}[${coin}] NEXT: ${nextMarket.slug.split('-').slice(-1)[0]}{/cyan-fg}`);
      }
    } catch (e: any) {
      log(`{red-fg}[${coin}] Scan failed: ${e.message}{/red-fg}`);
    }
  }

  if (needsResubscribe || !unifiedSubscription) {
    if (unifiedSubscription) {
      unifiedSubscription.unsubscribe();
      unifiedSubscription = null;
    }

    // 重建 token 映射
    tokenToWatcher.clear();
    const allTokenIds: string[] = [];

    for (const [coin, slots] of watchersByCoin.entries()) {
      for (const w of [slots.current, slots.next]) {
        if (w) {
          allTokenIds.push(w.market.upTokenId, w.market.downTokenId);
          tokenToWatcher.set(w.market.upTokenId, w);
          tokenToWatcher.set(w.market.downTokenId, w);
        }
      }
    }

    const marketCount = Array.from(watchersByCoin.values()).reduce(
      (sum, s) => sum + (s.current ? 1 : 0) + (s.next ? 1 : 0), 0
    );

    if (allTokenIds.length > 0) {
      unifiedSubscription = sdk.realtime.subscribeMarkets(allTokenIds, {
        onOrderbook: (book: any) => {
          lastWsData = Date.now();
          const id = book.assetId || book.tokenId || book.asset_id;
          const w = tokenToWatcher.get(id);
          if (w) {
            handleOrderbook(w, book);
          }
        },
      });
      log(`{cyan-fg}Subscribed to ${allTokenIds.length} tokens{/cyan-fg}`);
    }
  }

  render();
}

async function enforceExits() {
  const now = Date.now();
  for (const [slug, pos] of Array.from(positions.entries())) {
    const mLeft = nowMinutesLeft(pos.market);
    if (mLeft <= config.exitMinutes) {
      positions.delete(slug);
      log(`{yellow-fg}[${pos.coin}] Position closed (expiring){/yellow-fg}`);
      render();
    } else if (now - pos.openedAt > 12 * 60 * 60 * 1000) {
      positions.delete(slug);
      log(`{yellow-fg}[${pos.coin}] Position closed (timeout){/yellow-fg}`);
      render();
    }
  }
}

function cleanup() {
  fileLog.info('Shutting down...');

  // ✅ FIX: 清理所有定时器
  fileLog.info(`Clearing ${timers.length} timers...`);
  for (const timer of timers) {
    clearInterval(timer as any);  // clearInterval works for both interval and timeout
  }
  timers.length = 0;

  // 取消订阅
  if (unifiedSubscription) {
    unifiedSubscription.unsubscribe();
    unifiedSubscription = null;
  }

  // 清理评估 Promise（虽然它们会自然完成，但清空 Map 有助于 GC）
  evaluationPromises.clear();

  // 停止 SDK
  sdk?.stop?.();

  // 关闭日志流
  logStream.end();
}

// ========== 启动 ==========
async function main() {
  log('{cyan-fg}Starting Spread Arbitrage TUI...{/cyan-fg}');

  // 实盘模式需要私钥
  const privateKey = process.env.POLY_PRIVKEY || process.env.PRIVATE_KEY;
  if (!config.monitorOnly && !privateKey) {
    log('{red-fg}ERROR: Live mode requires POLY_PRIVKEY environment variable{/red-fg}');
    log('{yellow-fg}Run: export POLY_PRIVKEY=0x...{/yellow-fg}');
    log('{yellow-fg}Or use monitor mode: pnpm run tui:spread (without --live){/yellow-fg}');
    process.exit(1);
  }

  sdk = new PolymarketSDK(privateKey ? { privateKey } : undefined);

  // 实盘模式初始化交易服务
  if (!config.monitorOnly) {
    log('{gray-fg}Initializing trading service...{/gray-fg}');
    try {
      await sdk.start();
      log('{green-fg}Trading service ready{/green-fg}');

      // 刷新 CLOB API 的授权缓存
      log('{gray-fg}Refreshing CLOB allowance cache...{/gray-fg}');
      await sdk.tradingService.updateBalanceAllowance('COLLATERAL');
      const { balance, allowance } = await sdk.tradingService.getBalanceAllowance('COLLATERAL');

      // CLOB API 返回的是 USDC 原始值（6位小数），需要转换
      const balanceNum = parseFloat(balance) / 1e6;
      walletBalance = balanceNum;  // 更新全局状态
      const allowanceNum = parseFloat(allowance);
      const allowanceDisplay = isNaN(allowanceNum) || allowanceNum > 1e12 ? 'Unlimited' : `$${(allowanceNum / 1e6).toFixed(2)}`;

      log(`{cyan-fg}CLOB Balance: $${balanceNum.toFixed(2)}, Allowance: ${allowanceDisplay}{/cyan-fg}`);

      if (!isNaN(allowanceNum) && allowanceNum / 1e6 < 10) {
        log('{red-fg}WARNING: CLOB allowance too low! Orders may fail.{/red-fg}');
      }

      // 初始化 CTF Client 用于链上赎回
      ctfClient = new CTFClient({
        privateKey: privateKey!,
        rpcUrl: 'https://polygon-rpc.com',
        chainId: 137,
      });
      log('{gray-fg}CTF Client ready for auto-redemption{/gray-fg}');
    } catch (e: any) {
      log(`{red-fg}Failed to initialize trading: ${e.message}{/red-fg}`);
      log('{yellow-fg}Falling back to monitor mode{/yellow-fg}');
      config.monitorOnly = true;
    }
  }

  log('{gray-fg}Connecting WebSocket...{/gray-fg}');
  sdk.connect();

  // 监听连接状态
  sdk.realtime.on('connected', () => {
    wsConnected = true;
    fileLog.ws('RTDS connected');
    log('{green-fg}WebSocket connected{/green-fg}');
    render();
  });

  sdk.realtime.on('disconnected', () => {
    wsConnected = false;
    fileLog.ws('RTDS disconnected');
    log('{red-fg}WebSocket disconnected! Auto-reconnecting...{/red-fg}');
    render();
  });

  sdk.realtime.on('statusChange', (status: string) => {
    fileLog.ws('RTDS status change', status);
    log(`{gray-fg}WS Status: ${status}{/gray-fg}`);
  });

  // CLOB WebSocket 事件
  sdk.realtime.on('clobConnected', () => {
    fileLog.ws('CLOB connected');
    log('{green-fg}CLOB WebSocket connected{/green-fg}');
  });

  sdk.realtime.on('clobDisconnected', () => {
    fileLog.ws('CLOB disconnected');
    log('{red-fg}CLOB WebSocket disconnected!{/red-fg}');
  });

  sdk.realtime.on('clobError', (error: any) => {
    fileLog.ws('CLOB error', error);
    log(`{red-fg}CLOB Error: ${error}{/red-fg}`);
  });

  sdk.realtime.on('clobMaxReconnectReached', () => {
    fileLog.ws('CLOB max reconnect reached - giving up');
    log('{red-fg}CLOB: Max reconnect attempts reached!{/red-fg}');
  });

  try {
    await sdk.waitForConnection(10_000);
    wsConnected = true;
    log('{green-fg}WebSocket connected{/green-fg}');
  } catch (e) {
    log('{yellow-fg}WebSocket timeout, continuing...{/yellow-fg}');
  }

  // 不再主动断开重连，让 WebSocket 自己管理连接
  // REST API 刷新会处理数据过期的问题

  // 加载现有持仓
  if (!config.monitorOnly) {
    log('{gray-fg}Loading existing positions...{/gray-fg}');
    try {
      await loadExistingPositions();
    } catch (e: any) {
      log(`{yellow-fg}Failed to load positions: ${e.message}{/yellow-fg}`);
    }
  }

  await refreshMarkets();

  // 等待一下确保订阅生效
  await new Promise(r => setTimeout(r, 2000));

  // ✅ FIX: 定时刷新市场 - 存储定时器
  timers.push(setInterval(() => refreshMarkets(), 3 * 60 * 1000));
  timers.push(setInterval(() => enforceExits(), 15_000));
  timers.push(setInterval(() => render(), 1000)); // 每秒刷新界面

  // REST API 轮询（WebSocket 不稳定时的备用方案）
  // 每 5 秒检查，数据超过 10 秒没更新就用 REST API
  let restPollCount = 0;
  timers.push(setInterval(async () => {
    const now = Date.now();
    const staleThreshold = 10_000; // 10 秒没数据就认为 WS 不工作

    const watchers: MarketWatcher[] = [];
    for (const slots of watchersByCoin.values()) {
      if (slots.current) watchers.push(slots.current);
      if (slots.next) watchers.push(slots.next);
    }

    // 检查是否有任何数据过期
    const staleWatchers = watchers.filter(w => {
      const age = now - Math.max(w.up.updatedAt, w.down.updatedAt);
      return age > staleThreshold || w.up.updatedAt === 0;
    });

    if (staleWatchers.length === 0) return; // WS 正常工作

    // 轮询过期的市场（每次只查一个，避免限流）
    const w = staleWatchers[restPollCount % staleWatchers.length];
    restPollCount++;

    try {
      const book = await sdk.markets.getOrderbook(w.market.conditionId);
      if (book) {
        if (book.yes) {
          w.up.ask = book.yes.bestAsk || w.up.ask;
          w.up.bid = book.yes.bestBid || w.up.bid;
          w.up.askSize = book.yes.askDepth || w.up.askSize;
          w.up.bidSize = book.yes.bidDepth || w.up.bidSize;
          w.up.updatedAt = now;
        }
        if (book.no) {
          w.down.ask = book.no.bestAsk || w.down.ask;
          w.down.bid = book.no.bestBid || w.down.bid;
          w.down.askSize = book.no.askDepth || w.down.askSize;
          w.down.bidSize = book.no.bidDepth || w.down.bidSize;
          w.down.updatedAt = now;
        }
        // ✅ FIX: 触发机会评估（使用并发保护）
        const marketKey = w.market.slug;
        if (!evaluationPromises.has(marketKey)) {
          const evaluationPromise = evaluateOpportunity(w)
            .catch((e: any) => {
              // ✅ FIX: 记录评估错误
              fileLog.error(`[REST evaluation ${w.coin}] Error:`, e instanceof Error ? e.message : String(e));
            })
            .finally(() => evaluationPromises.delete(marketKey));
          evaluationPromises.set(marketKey, evaluationPromise);
          await evaluationPromise;
        }
        render();
      }
    } catch (e: any) {
      // ✅ FIX: 记录错误而非静默处理
      fileLog.error('[REST API polling] Error:', e instanceof Error ? e.message : String(e));
    }
  }, 5_000)); // 每 5 秒检查

  // ✅ FIX: 每 30 秒检查并自动赎回已结算的持仓 - 存储定时器
  if (!config.monitorOnly) {
    timers.push(setInterval(() => autoRedeemSettledPositions(), 30_000));
    // 启动时也检查一次
    timers.push(setTimeout(() => autoRedeemSettledPositions(), 5000));

    // 每 15 秒刷新账户余额
    timers.push(setInterval(() => refreshAccountBalance(), 15_000));
    timers.push(setTimeout(() => refreshAccountBalance(), 3000));
  }

  log('{green-fg}Ready! Press q to quit{/green-fg}');
  render();
}

main().catch(e => {
  console.error('Failed to start:', e);
  process.exit(1);
});
