/**
 * 回测引擎
 */

import type { Strategy, MarketState, Position, Trade, StrategyResult } from './strategies.js';

// Extended position to track entry fees
interface PositionWithFees extends Position {
  upEntryFee: number;
  downEntryFee: number;
}

export interface BacktestConfig {
  initialCapital: number;
  feeRate: number;       // 固定手续费率 (不使用，改用动态费率)
  slippage: number;      // 滑点 (如 0.002 = 0.2%)
  maxPositionSize: number;
  fillRate: number;      // 成交率 (如 0.8 = 80% 的订单能成交)
  useDynamicFee: boolean; // 使用 Polymarket 真实动态手续费
}

/**
 * Polymarket 15分钟市场手续费计算
 *
 * 真实费率结构 (2024):
 * - Maker: 0% (挂单不收费)
 * - Taker: 动态费率，基于市场和价格
 *
 * 对于回测我们使用市价单 (taker)，费率模型:
 * - 基础费率: 1.5% (15分钟市场实测平均值)
 * - 价格调整: 价格越极端(接近0或1)，费率略低
 *
 * 公式: fee_rate = BASE_RATE * (0.5 + 2 * price * (1 - price))
 * - price=0.5 时: 1.5% * 1.0 = 1.5%
 * - price=0.2 或 0.8 时: 1.5% * 0.82 = 1.23%
 * - price=0.1 或 0.9 时: 1.5% * 0.68 = 1.02%
 */
const TAKER_FEE_BASE_RATE = 0.015; // 1.5% 基础费率

export function calculateDynamicFee(price: number, size: number): number {
  // 价格调整因子: 0.5 ~ 1.0
  const priceAdjustment = 0.5 + 2 * price * (1 - price);
  const feeRate = TAKER_FEE_BASE_RATE * priceAdjustment;

  // 费用 = 交易金额 * 费率
  const tradeValue = price * size;
  return tradeValue * feeRate;
}

export interface MarketData {
  timestamp: number;
  upAsk: number;
  upBid: number;
  upAskSize: number;
  downAsk: number;
  downBid: number;
  downAskSize: number;
  binancePrice?: number;
  marketEndTime: number; // 市场结算时间
  marketSlug?: string;
}

export class BacktestEngine {
  private config: BacktestConfig;
  private capital: number;
  private position: PositionWithFees | null = null;
  private trades: Trade[] = [];
  private equityCurve: { timestamp: number; equity: number }[] = [];
  private totalFeesPaid: number = 0;
  private ordersAttempted: number = 0;
  private ordersFilled: number = 0;

  constructor(config: Partial<BacktestConfig> = {}) {
    this.config = {
      initialCapital: 1000,
      feeRate: 0.001,    // 0.1% 手续费 (备用)
      slippage: 0.005,   // 0.5% 滑点 (更真实)
      maxPositionSize: 100,
      fillRate: 0.7,     // 70% 成交率 (保守估计)
      useDynamicFee: true, // 使用 Polymarket 真实费率
      ...config
    };
    this.capital = this.config.initialCapital;
  }

  /**
   * 计算手续费
   */
  private calculateFee(price: number, size: number): number {
    if (this.config.useDynamicFee) {
      return calculateDynamicFee(price, size);
    }
    return price * size * this.config.feeRate;
  }

  /**
   * 检查订单是否成交 (基于订单深度的成交率模拟)
   *
   * @param orderSize - 订单大小
   * @param availableSize - 订单簿可用深度
   * @returns 是否成交
   */
  private checkFill(orderSize: number, availableSize: number): boolean {
    this.ordersAttempted++;

    // 基于订单大小 vs 可用深度计算成交概率
    // sizeRatio < 0.3: 90% 成交率 (小单容易成交)
    // sizeRatio 0.3-0.7: 70% 成交率
    // sizeRatio 0.7-1.0: 50% 成交率
    // sizeRatio > 1.0: 20% 成交率 (超过深度很难成交)
    const sizeRatio = orderSize / Math.max(availableSize, 1);

    let fillProb: number;
    if (sizeRatio < 0.3) {
      fillProb = 0.9;
    } else if (sizeRatio < 0.7) {
      fillProb = 0.7;
    } else if (sizeRatio <= 1.0) {
      fillProb = 0.5;
    } else {
      fillProb = 0.2;
    }

    // 应用配置的基础成交率作为上限
    fillProb = Math.min(fillProb, this.config.fillRate);

    if (Math.random() < fillProb) {
      this.ordersFilled++;
      return true;
    }
    return false;
  }

  /**
   * 运行回测
   */
  run(strategy: Strategy, data: MarketData[]): StrategyResult {
    this.reset();

    // 重置策略状态（如果策略有状态）
    if (strategy.reset) {
      strategy.reset();
    }

    let previousState: MarketState | null = null;

    for (const bar of data) {
      const state = this.toMarketState(bar, data);

      if (this.position && previousState && previousState.marketEndTime !== state.marketEndTime) {
        this.forceClose(previousState);
      }

      // 检查是否需要退出
      // 注意: 同一 bar 内只执行一个操作（退出或入场），更符合真实交易
      if (this.position) {
        if (this.position.marketEndTime !== state.marketEndTime) {
          previousState = state;
          continue;
        }
        const exitSignal = strategy.shouldExit(state, this.position);
        if (exitSignal.exit && exitSignal.action) {
          this.executeExit(exitSignal.action, state, exitSignal.reason);
          continue; // 退出后跳过本 bar 的入场检查
        }
      }

      // 检查是否需要入场
      const enterSignal = strategy.shouldEnter(state, this.position);
      if (enterSignal.enter && enterSignal.action && enterSignal.size) {
        this.executeEnter(enterSignal.action, enterSignal.size, state, enterSignal.reason);
      }

      // 记录权益曲线
      this.equityCurve.push({
        timestamp: bar.timestamp,
        equity: this.calculateEquity(state)
      });

      previousState = state;
    }

    // 强制平仓未结算的仓位
    if (this.position && previousState) {
      this.forceClose(previousState);
    }

    return this.calculateResult(strategy.name);
  }

  private toMarketState(bar: MarketData, allData: MarketData[]): MarketState {
    const minutesLeft = (bar.marketEndTime - bar.timestamp) / 60000;

    // 计算 Binance 价格变化
    let binancePriceChange: number | undefined;
    if (bar.binancePrice) {
      // 找到这轮市场开始时的价格
      const marketStartTime = bar.marketEndTime - 15 * 60 * 1000; // 15分钟前
      const startBar = allData.find(d =>
        d.timestamp >= marketStartTime && d.binancePrice
      );
      if (startBar?.binancePrice) {
        binancePriceChange = ((bar.binancePrice - startBar.binancePrice) / startBar.binancePrice) * 100;
      }
    }

    return {
      timestamp: bar.timestamp,
      upAsk: bar.upAsk,
      upBid: bar.upBid,
      upAskSize: bar.upAskSize,
      downAsk: bar.downAsk,
      downBid: bar.downBid,
      downAskSize: bar.downAskSize,
      binancePrice: bar.binancePrice,
      binancePriceChange,
      minutesLeft: Math.max(0, minutesLeft),
      marketEndTime: bar.marketEndTime,
      marketSlug: bar.marketSlug
    };
  }

  private executeEnter(
    action: 'BUY_UP' | 'BUY_DOWN' | 'BUY_BOTH',
    size: number,
    state: MarketState,
    reason?: string
  ) {
    const actualSize = Math.min(size, this.config.maxPositionSize);
    if (this.position && this.position.marketEndTime !== state.marketEndTime) {
      return;
    }

    // 根据买入方向获取可用深度
    let availableSize: number;
    if (action === 'BUY_UP') {
      availableSize = state.upAskSize;
    } else if (action === 'BUY_DOWN') {
      availableSize = state.downAskSize;
    } else {
      // BUY_BOTH: 取两边深度的最小值
      availableSize = Math.min(state.upAskSize, state.downAskSize);
    }

    // 检查成交率 (基于订单深度)
    if (!this.checkFill(actualSize, availableSize)) return;

    if (action === 'BUY_UP') {
      const price = state.upAsk * (1 + this.config.slippage);
      const fee = this.calculateFee(price, actualSize);
      const cost = price * actualSize + fee;
      this.totalFeesPaid += fee;

      if (cost > this.capital) return;

      if (this.position && this.position.side === 'DOWN') {
        // 对冲: DOWN -> BOTH
        this.position = {
          side: 'BOTH',
          upQty: actualSize,
          downQty: this.position.downQty,
          upEntryPrice: price,
          downEntryPrice: this.position.downEntryPrice,
          upEntryFee: fee,
          downEntryFee: this.position.downEntryFee,
          entryTime: this.position.entryTime,
          marketEndTime: state.marketEndTime,
          marketSlug: state.marketSlug
        };
      } else {
        this.position = {
          side: 'UP',
          upQty: actualSize,
          downQty: 0,
          upEntryPrice: price,
          downEntryPrice: 0,
          upEntryFee: fee,
          downEntryFee: 0,
          entryTime: state.timestamp,
          marketEndTime: state.marketEndTime,
          marketSlug: state.marketSlug
        };
      }

      this.capital -= cost;
      this.trades.push({
        timestamp: state.timestamp,
        action: 'BUY_UP',
        price,
        size: actualSize,
        cost
      });
    }

    else if (action === 'BUY_DOWN') {
      const price = state.downAsk * (1 + this.config.slippage);
      const fee = this.calculateFee(price, actualSize);
      const cost = price * actualSize + fee;
      this.totalFeesPaid += fee;

      if (cost > this.capital) return;

      if (this.position && this.position.side === 'UP') {
        // 对冲: UP -> BOTH
        this.position = {
          side: 'BOTH',
          upQty: this.position.upQty,
          downQty: actualSize,
          upEntryPrice: this.position.upEntryPrice,
          downEntryPrice: price,
          upEntryFee: this.position.upEntryFee,
          downEntryFee: fee,
          entryTime: this.position.entryTime,
          marketEndTime: state.marketEndTime,
          marketSlug: state.marketSlug
        };
      } else {
        this.position = {
          side: 'DOWN',
          upQty: 0,
          downQty: actualSize,
          upEntryPrice: 0,
          downEntryPrice: price,
          upEntryFee: 0,
          downEntryFee: fee,
          entryTime: state.timestamp,
          marketEndTime: state.marketEndTime,
          marketSlug: state.marketSlug
        };
      }

      this.capital -= cost;
      this.trades.push({
        timestamp: state.timestamp,
        action: 'BUY_DOWN',
        price,
        size: actualSize,
        cost
      });
    }

    else if (action === 'BUY_BOTH') {
      const upPrice = state.upAsk * (1 + this.config.slippage);
      const downPrice = state.downAsk * (1 + this.config.slippage);
      const upFee = this.calculateFee(upPrice, actualSize);
      const downFee = this.calculateFee(downPrice, actualSize);
      const totalCost = (upPrice + downPrice) * actualSize + upFee + downFee;
      this.totalFeesPaid += upFee + downFee;

      if (totalCost > this.capital) return;

      this.position = {
        side: 'BOTH',
        upQty: actualSize,
        downQty: actualSize,
        upEntryPrice: upPrice,
        downEntryPrice: downPrice,
        upEntryFee: upFee,
        downEntryFee: downFee,
        entryTime: state.timestamp,
        marketEndTime: state.marketEndTime,
        marketSlug: state.marketSlug
      };

      this.capital -= totalCost;
      this.trades.push({
        timestamp: state.timestamp,
        action: 'BUY_BOTH',
        price: upPrice + downPrice,
        size: actualSize,
        cost: totalCost
      });
    }
  }

  private executeExit(
    action: 'SELL_UP' | 'SELL_DOWN' | 'SELL_BOTH',
    state: MarketState,
    reason?: string
  ) {
    if (!this.position) return;

    if (action === 'SELL_UP' && this.position.upQty > 0) {
      const price = state.upBid * (1 - this.config.slippage);
      const fee = this.calculateFee(price, this.position.upQty);
      const revenue = price * this.position.upQty - fee;
      this.totalFeesPaid += fee;
      // Bug fix: include entry fee in cost calculation
      const cost = this.position.upEntryPrice * this.position.upQty + this.position.upEntryFee;
      const pnl = revenue - cost;

      this.capital += revenue;
      this.trades.push({
        timestamp: state.timestamp,
        action: 'SELL_UP',
        price,
        size: this.position.upQty,
        cost: revenue,
        pnl
      });

      if (this.position.side === 'BOTH') {
        this.position.side = 'DOWN';
        this.position.upQty = 0;
      } else {
        this.position = null;
      }
    }

    else if (action === 'SELL_DOWN' && this.position.downQty > 0) {
      const price = state.downBid * (1 - this.config.slippage);
      const fee = this.calculateFee(price, this.position.downQty);
      const revenue = price * this.position.downQty - fee;
      this.totalFeesPaid += fee;
      // Bug fix: include entry fee in cost calculation
      const cost = this.position.downEntryPrice * this.position.downQty + this.position.downEntryFee;
      const pnl = revenue - cost;

      this.capital += revenue;
      this.trades.push({
        timestamp: state.timestamp,
        action: 'SELL_DOWN',
        price,
        size: this.position.downQty,
        cost: revenue,
        pnl
      });

      if (this.position.side === 'BOTH') {
        this.position.side = 'UP';
        this.position.downQty = 0;
      } else {
        this.position = null;
      }
    }

    else if (action === 'SELL_BOTH') {
      this.forceClose(state);
    }
  }

  private forceClose(state: MarketState) {
    if (!this.position) return;

    // Bug fix: Handle asymmetric positions properly
    if (this.position.side === 'BOTH') {
      const pairedQty = Math.min(this.position.upQty, this.position.downQty);
      const excessUp = this.position.upQty - pairedQty;
      const excessDown = this.position.downQty - pairedQty;

      // 1. Settle paired quantity at $1 (no fee on settlement)
      if (pairedQty > 0) {
        const settleRevenue = pairedQty * 1.0;
        // Cost includes proportional entry fees
        const upRatio = pairedQty / this.position.upQty;
        const downRatio = pairedQty / this.position.downQty;
        const entryCost = (this.position.upEntryPrice * pairedQty) +
                          (this.position.downEntryPrice * pairedQty) +
                          (this.position.upEntryFee * upRatio) +
                          (this.position.downEntryFee * downRatio);
        const pnl = settleRevenue - entryCost;

        this.capital += settleRevenue;
        this.trades.push({
          timestamp: state.timestamp,
          action: 'SELL_BOTH',
          price: 1.0,
          size: pairedQty,
          cost: settleRevenue,
          pnl
        });
      }

      // 2. Handle excess UP shares - worth $0 or $1 depending on outcome
      // For backtest, assume 50/50 outcome, so expected value = $0.5
      // But more realistically, just sell at market bid
      if (excessUp > 0) {
        const price = state.upBid * (1 - this.config.slippage);
        const fee = this.calculateFee(price, excessUp);
        const revenue = price * excessUp - fee;
        this.totalFeesPaid += fee;
        const excessUpRatio = excessUp / this.position.upQty;
        const entryCost = this.position.upEntryPrice * excessUp +
                          this.position.upEntryFee * excessUpRatio;
        const pnl = revenue - entryCost;

        this.capital += revenue;
        this.trades.push({
          timestamp: state.timestamp,
          action: 'SELL_UP',
          price,
          size: excessUp,
          cost: revenue,
          pnl
        });
      }

      // 3. Handle excess DOWN shares
      if (excessDown > 0) {
        const price = state.downBid * (1 - this.config.slippage);
        const fee = this.calculateFee(price, excessDown);
        const revenue = price * excessDown - fee;
        this.totalFeesPaid += fee;
        const excessDownRatio = excessDown / this.position.downQty;
        const entryCost = this.position.downEntryPrice * excessDown +
                          this.position.downEntryFee * excessDownRatio;
        const pnl = revenue - entryCost;

        this.capital += revenue;
        this.trades.push({
          timestamp: state.timestamp,
          action: 'SELL_DOWN',
          price,
          size: excessDown,
          cost: revenue,
          pnl
        });
      }
    }
    // 单边仓位按当前 bid 价格卖出
    else if (this.position.side === 'UP') {
      const price = state.upBid * (1 - this.config.slippage);
      const fee = this.calculateFee(price, this.position.upQty);
      const revenue = price * this.position.upQty - fee;
      this.totalFeesPaid += fee;
      // Bug fix: include entry fee in cost calculation
      const pnl = revenue - (this.position.upEntryPrice * this.position.upQty + this.position.upEntryFee);

      this.capital += revenue;
      this.trades.push({
        timestamp: state.timestamp,
        action: 'SELL_UP',
        price,
        size: this.position.upQty,
        cost: revenue,
        pnl
      });
    }
    else if (this.position.side === 'DOWN') {
      const price = state.downBid * (1 - this.config.slippage);
      const fee = this.calculateFee(price, this.position.downQty);
      const revenue = price * this.position.downQty - fee;
      this.totalFeesPaid += fee;
      // Bug fix: include entry fee in cost calculation
      const pnl = revenue - (this.position.downEntryPrice * this.position.downQty + this.position.downEntryFee);

      this.capital += revenue;
      this.trades.push({
        timestamp: state.timestamp,
        action: 'SELL_DOWN',
        price,
        size: this.position.downQty,
        cost: revenue,
        pnl
      });
    }

    this.position = null;
  }

  private calculateEquity(state: MarketState): number {
    let equity = this.capital;

    if (this.position) {
      if (this.position.upQty > 0) {
        equity += state.upBid * this.position.upQty;
      }
      if (this.position.downQty > 0) {
        equity += state.downBid * this.position.downQty;
      }
    }

    return equity;
  }

  private calculateResult(strategyName: string): StrategyResult {
    const pnls = this.trades.filter(t => t.pnl !== undefined).map(t => t.pnl!);
    const wins = pnls.filter(p => p > 0);
    const losses = pnls.filter(p => p < 0);

    // 计算最大回撤
    let maxDrawdown = 0;
    let peak = this.config.initialCapital;
    for (const point of this.equityCurve) {
      if (point.equity > peak) peak = point.equity;
      const drawdown = (peak - point.equity) / peak;
      if (drawdown > maxDrawdown) maxDrawdown = drawdown;
    }

    // 计算 Sharpe Ratio (简化版)
    const returns = [];
    for (let i = 1; i < this.equityCurve.length; i++) {
      const ret = (this.equityCurve[i].equity - this.equityCurve[i-1].equity) / this.equityCurve[i-1].equity;
      returns.push(ret);
    }
    const avgReturn = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
    const stdReturn = returns.length > 1 ?
      Math.sqrt(returns.map(r => Math.pow(r - avgReturn, 2)).reduce((a, b) => a + b, 0) / returns.length) : 1;
    const sharpeRatio = stdReturn > 0 ? (avgReturn / stdReturn) * Math.sqrt(252 * 24 * 4) : 0; // 年化

    return {
      strategyName,
      trades: this.trades,
      totalPnL: this.capital - this.config.initialCapital,
      winRate: pnls.length > 0 ? wins.length / pnls.length : 0,
      maxDrawdown,
      sharpeRatio,
      totalTrades: pnls.length,
      avgProfit: wins.length > 0 ? wins.reduce((a, b) => a + b, 0) / wins.length : 0,
      avgLoss: losses.length > 0 ? losses.reduce((a, b) => a + b, 0) / losses.length : 0,
      totalFeesPaid: this.totalFeesPaid,
      fillRate: this.ordersAttempted > 0 ? this.ordersFilled / this.ordersAttempted : 0,
      ordersAttempted: this.ordersAttempted
    };
  }

  private reset() {
    this.capital = this.config.initialCapital;
    this.position = null;
    this.trades = [];
    this.equityCurve = [];
    this.totalFeesPaid = 0;
    this.ordersAttempted = 0;
    this.ordersFilled = 0;
  }
}

/**
 * 格式化回测结果
 */
export function formatResult(result: StrategyResult, initialCapital: number = 1000): string {
  const lines = [
    `\n${'='.repeat(55)}`,
    `Strategy: ${result.strategyName}`,
    `${'='.repeat(55)}`,
    `Total PnL:     $${result.totalPnL.toFixed(2)} (${((result.totalPnL / initialCapital) * 100).toFixed(2)}%)`,
    `Total Trades:  ${result.totalTrades}`,
    `Win Rate:      ${(result.winRate * 100).toFixed(1)}%`,
    `Avg Profit:    $${result.avgProfit.toFixed(2)}`,
    `Avg Loss:      $${result.avgLoss.toFixed(2)}`,
    `Max Drawdown:  ${(result.maxDrawdown * 100).toFixed(2)}%`,
    `Sharpe Ratio:  ${result.sharpeRatio.toFixed(2)}`,
    `───────────────────────────────────────────────────────`,
    `Fees Paid:     $${result.totalFeesPaid.toFixed(2)}`,
    `Fill Rate:     ${(result.fillRate * 100).toFixed(1)}% (${result.ordersAttempted} orders)`,
    `Net After Fee: $${(result.totalPnL).toFixed(2)}`,
    `${'='.repeat(55)}`
  ];
  return lines.join('\n');
}
