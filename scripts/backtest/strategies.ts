/**
 * 套利策略定义
 */

export interface MarketState {
  timestamp: number;
  upAsk: number;
  upBid: number;
  upAskSize: number;
  downAsk: number;
  downBid: number;
  downAskSize: number;
  binancePrice?: number;
  binancePriceChange?: number; // 相对于开盘价的变化%
  minutesLeft: number;
  marketEndTime: number; // 市场结算时间，用于区分不同市场
  marketSlug?: string;
}

export interface Position {
  side: 'UP' | 'DOWN' | 'BOTH';
  upQty: number;
  downQty: number;
  upEntryPrice: number;
  downEntryPrice: number;
  entryTime: number;
  marketEndTime: number;
  marketSlug?: string;
}

export interface Trade {
  timestamp: number;
  action: 'BUY_UP' | 'BUY_DOWN' | 'BUY_BOTH' | 'SELL_UP' | 'SELL_DOWN' | 'SELL_BOTH';
  price: number;
  size: number;
  cost: number;
  pnl?: number;
}

export interface StrategyResult {
  strategyName: string;
  trades: Trade[];
  totalPnL: number;
  winRate: number;
  maxDrawdown: number;
  sharpeRatio: number;
  totalTrades: number;
  avgProfit: number;
  avgLoss: number;
  totalFeesPaid: number;   // 总手续费
  fillRate: number;        // 实际成交率
  ordersAttempted: number; // 尝试下单数
}

export interface Strategy {
  name: string;
  description: string;

  /**
   * 重置策略状态 - 有状态的策略需要实现此方法
   * 在每次回测开始前调用
   */
  reset?(): void;

  // 策略逻辑
  shouldEnter(state: MarketState, position: Position | null): {
    enter: boolean;
    action?: 'BUY_UP' | 'BUY_DOWN' | 'BUY_BOTH';
    size?: number;
    reason?: string;
  };

  shouldExit(state: MarketState, position: Position): {
    exit: boolean;
    action?: 'SELL_UP' | 'SELL_DOWN' | 'SELL_BOTH';
    reason?: string;
  };
}

/**
 * 策略1: 双边套利 (Spread Arbitrage)
 * 当 UP_Ask + DOWN_Ask < 阈值时，同时买入两边
 * 结算时总能获得 $1，利润 = 1 - 买入成本
 */
const SLIPPAGE_BUFFER = 0.005; // 与回测引擎保持一致
const FEE_BUFFER = 0.012;      // 估算 taker 费率
const MIN_LOCKED_PROFIT = 0.01; // 至少锁定 1% 利润
const MIN_DEPTH = 20;
export const SpreadArbitrageStrategy: Strategy = {
  name: 'Spread Arbitrage',
  description: '考虑滑点+手续费，成本低于 $0.99 时建双边仓，锁定 >=1% 利润',

  shouldEnter(state, position) {
    if (position) return { enter: false };

    const costUp = state.upAsk * (1 + SLIPPAGE_BUFFER) + state.upAsk * FEE_BUFFER;
    const costDown = state.downAsk * (1 + SLIPPAGE_BUFFER) + state.downAsk * FEE_BUFFER;
    const totalCost = costUp + costDown;
    const lockedProfit = 1 - totalCost;

    if (lockedProfit >= MIN_LOCKED_PROFIT) {
      const minSize = Math.min(state.upAskSize, state.downAskSize);
      if (minSize >= MIN_DEPTH) {
        return {
          enter: true,
          action: 'BUY_BOTH',
          size: Math.min(minSize, 50),
          reason: `Cost=${totalCost.toFixed(3)}, Locked ${(lockedProfit * 100).toFixed(2)}%`
        };
      }
    }
    return { enter: false };
  },

  shouldExit(state, position) {
    // 持有到结算，不主动退出
    if (state.minutesLeft <= 0.25) {
      return { exit: true, action: 'SELL_BOTH', reason: 'Approaching settlement' };
    }
    return { exit: false };
  }
};

/**
 * 策略2: Dip 套利 (Dip Arbitrage) - 真正的双边套利
 *
 * 核心逻辑：
 * 1. 每个15分钟市场独立处理
 * 2. 在市场内部检测瞬时暴跌（时间窗口内价格跌幅）
 * 3. 买入暴跌侧后，等待对冲条件满足再买入另一侧
 * 4. 双边持有到结算获得 $1，不中途单边卖出
 */
export class DipArbitrageStrategy implements Strategy {
  name = 'Dip Arbitrage';
  description = '15分钟市场内检测暴跌，双边对冲套利';

  // 配置参数
  private dipThreshold = 0.10; // 10% 跌幅触发 Leg1
  private hedgeThreshold = 0.96; // 对冲成本阈值 (4% 利润空间)
  private slidingWindowMs = 180000; // 3分钟滑动窗口 (分钟级数据需要更长窗口)
  private leg2TimeoutMinutes = 10; // Leg2 超时时间

  // 状态 - 按市场分组
  private currentMarketEndTime: number = 0;
  private priceHistory: Array<{ timestamp: number; upAsk: number; downAsk: number }> = [];
  private marketOpenPrices: { up: number; down: number } | null = null;

  /**
   * 重置策略状态 - 每次回测前调用
   */
  reset(): void {
    this.currentMarketEndTime = 0;
    this.priceHistory = [];
    this.marketOpenPrices = null;
  }

  /**
   * 检测新市场，重置状态
   */
  private checkNewMarket(state: MarketState): void {
    if (state.marketEndTime !== this.currentMarketEndTime) {
      // 新市场开始
      this.currentMarketEndTime = state.marketEndTime;
      this.priceHistory = [];
      this.marketOpenPrices = {
        up: state.upAsk,
        down: state.downAsk
      };
    }
  }

  /**
   * 记录价格历史
   */
  private recordPrice(state: MarketState): void {
    this.priceHistory.push({
      timestamp: state.timestamp,
      upAsk: state.upAsk,
      downAsk: state.downAsk
    });

    // 只保留滑动窗口内的数据
    const cutoff = state.timestamp - this.slidingWindowMs;
    this.priceHistory = this.priceHistory.filter(p => p.timestamp >= cutoff);
  }

  /**
   * 获取滑动窗口开始时的价格
   */
  private getWindowStartPrice(side: 'UP' | 'DOWN'): number | null {
    if (this.priceHistory.length < 2) return null;
    const oldest = this.priceHistory[0];
    return side === 'UP' ? oldest.upAsk : oldest.downAsk;
  }

  shouldEnter(state: MarketState, position: Position | null) {
    // 检测新市场
    this.checkNewMarket(state);

    // 记录价格
    this.recordPrice(state);

    // === 情况1: 已有单边仓位，检查是否可以对冲 ===
    if (position && position.side !== 'BOTH') {
      // 检查 Leg2 是否超时
      const holdingMinutes = (state.timestamp - position.entryTime) / 60000;
      if (holdingMinutes > this.leg2TimeoutMinutes) {
        // 超时不再等待对冲，让 shouldExit 处理
        return { enter: false };
      }

      if (position.side === 'UP') {
        const hedgeCost = position.upEntryPrice + state.downAsk;
        if (hedgeCost < this.hedgeThreshold) {
          return {
            enter: true,
            action: 'BUY_DOWN' as const,
            size: position.upQty, // 必须与 Leg1 相同
            reason: `Leg2 Hedge: ${position.upEntryPrice.toFixed(3)}+${state.downAsk.toFixed(3)}=${hedgeCost.toFixed(3)}`
          };
        }
      } else if (position.side === 'DOWN') {
        const hedgeCost = state.upAsk + position.downEntryPrice;
        if (hedgeCost < this.hedgeThreshold) {
          return {
            enter: true,
            action: 'BUY_UP' as const,
            size: position.downQty, // 必须与 Leg1 相同
            reason: `Leg2 Hedge: ${state.upAsk.toFixed(3)}+${position.downEntryPrice.toFixed(3)}=${hedgeCost.toFixed(3)}`
          };
        }
      }
      return { enter: false };
    }

    // === 情况2: 无仓位，检测暴跌信号 (Leg1) ===
    if (position) return { enter: false }; // 已有 BOTH 仓位，不再入场

    // 只在市场前半段交易 (留时间给 Leg2)
    if (state.minutesLeft < 5) return { enter: false };

    // 需要足够的历史数据
    if (this.priceHistory.length < 3) return { enter: false };

    const upStartPrice = this.getWindowStartPrice('UP');
    const downStartPrice = this.getWindowStartPrice('DOWN');

    if (!upStartPrice || !downStartPrice) return { enter: false };

    // 计算滑动窗口内的跌幅
    const upDip = (upStartPrice - state.upAsk) / upStartPrice;
    const downDip = (downStartPrice - state.downAsk) / downStartPrice;

    // UP 暴跌，买入 UP
    if (upDip >= this.dipThreshold && state.upAskSize >= 10) {
      // 预检查：对冲是否有可能盈利
      const estimatedHedgeCost = state.upAsk + state.downAsk;
      if (estimatedHedgeCost < 1.0) { // 当前总成本 < $1 才有意义
        return {
          enter: true,
          action: 'BUY_UP' as const,
          size: Math.min(state.upAskSize, 50),
          reason: `Leg1 UP Dip: ${(upDip * 100).toFixed(1)}% in ${this.slidingWindowMs/1000}s`
        };
      }
    }

    // DOWN 暴跌，买入 DOWN
    if (downDip >= this.dipThreshold && state.downAskSize >= 10) {
      const estimatedHedgeCost = state.upAsk + state.downAsk;
      if (estimatedHedgeCost < 1.0) {
        return {
          enter: true,
          action: 'BUY_DOWN' as const,
          size: Math.min(state.downAskSize, 50),
          reason: `Leg1 DOWN Dip: ${(downDip * 100).toFixed(1)}% in ${this.slidingWindowMs/1000}s`
        };
      }
    }

    return { enter: false };
  }

  shouldExit(state: MarketState, position: Position) {
    // === 双边仓位：持有到结算 ===
    if (position.side === 'BOTH') {
      if (state.minutesLeft <= 0) {
        return { exit: true, action: 'SELL_BOTH' as const, reason: 'Settlement' };
      }
      return { exit: false };
    }

    // === 单边仓位：检查是否需要止损或强制平仓 ===

    // 1. Leg2 超时：强制平仓止损
    const holdingMinutes = (state.timestamp - position.entryTime) / 60000;
    if (holdingMinutes > this.leg2TimeoutMinutes) {
      const action = position.side === 'UP' ? 'SELL_UP' as const : 'SELL_DOWN' as const;
      return { exit: true, action, reason: `Leg2 Timeout (${holdingMinutes.toFixed(0)}min)` };
    }

    // 2. 市场即将结算但未对冲：强制平仓
    if (state.minutesLeft <= 1) {
      const action = position.side === 'UP' ? 'SELL_UP' as const : 'SELL_DOWN' as const;
      return { exit: true, action, reason: 'Market Ending - Unhedged' };
    }

    // 3. 大幅亏损止损 (> 20%)
    if (position.side === 'UP') {
      const loss = (position.upEntryPrice - state.upBid) / position.upEntryPrice;
      if (loss > 0.20) {
        return { exit: true, action: 'SELL_UP' as const, reason: `StopLoss ${(loss * 100).toFixed(1)}%` };
      }
    } else if (position.side === 'DOWN') {
      const loss = (position.downEntryPrice - state.downBid) / position.downEntryPrice;
      if (loss > 0.20) {
        return { exit: true, action: 'SELL_DOWN' as const, reason: `StopLoss ${(loss * 100).toFixed(1)}%` };
      }
    }

    // 不主动止盈卖出 - 等待对冲
    return { exit: false };
  }
}

/**
 * 策略3: 时间衰减套利 (Time Decay Arbitrage)
 * 在最后几分钟，价格波动加大，寻找套利机会
 */
export const TimeDecayStrategy: Strategy = {
  name: 'Time Decay',
  description: '最后5分钟监控价差，快速进出',

  shouldEnter(state, position) {
    if (position) return { enter: false };

    // 只在最后5分钟交易
    if (state.minutesLeft > 5 || state.minutesLeft <= 0.5) {
      return { enter: false };
    }

    const buySum = state.upAsk + state.downAsk;

    // 在最后几分钟，阈值可以放宽一点
    if (buySum < 0.99 && buySum > 0) {
      const minSize = Math.min(state.upAskSize, state.downAskSize);
      if (minSize >= 5) {
        return {
          enter: true,
          action: 'BUY_BOTH',
          size: Math.min(minSize, 50),
          reason: `TimeDecay: Sum=${buySum.toFixed(3)}, ${state.minutesLeft.toFixed(1)}min left`
        };
      }
    }

    return { enter: false };
  },

  shouldExit(state, position) {
    if (state.minutesLeft <= 0) {
      return { exit: true, action: 'SELL_BOTH', reason: 'Settled' };
    }
    return { exit: false };
  }
};

/**
 * 策略4: 趋势跟随 (Trend Following)
 * 跟随 Binance 价格趋势，买入对应方向
 */
export const TrendFollowingStrategy: Strategy = {
  name: 'Trend Following',
  description: '跟随 Binance 价格趋势，预测 UP/DOWN 结果',

  shouldEnter(state, position) {
    if (position) return { enter: false };
    if (state.binancePriceChange === undefined) return { enter: false };

    // 只在有明确趋势时交易
    const threshold = 0.3; // 0.3% 价格变化

    // 价格上涨 -> 买 UP
    if (state.binancePriceChange > threshold) {
      // 检查 UP 价格是否被低估
      if (state.upAsk < 0.7 && state.upAskSize >= 20) {
        return {
          enter: true,
          action: 'BUY_UP',
          size: Math.min(state.upAskSize, 50),
          reason: `Bullish ${state.binancePriceChange.toFixed(2)}%, UP=${state.upAsk.toFixed(2)}`
        };
      }
    }

    // 价格下跌 -> 买 DOWN
    if (state.binancePriceChange < -threshold) {
      if (state.downAsk < 0.7 && state.downAskSize >= 20) {
        return {
          enter: true,
          action: 'BUY_DOWN',
          size: Math.min(state.downAskSize, 50),
          reason: `Bearish ${state.binancePriceChange.toFixed(2)}%, DOWN=${state.downAsk.toFixed(2)}`
        };
      }
    }

    return { enter: false };
  },

  shouldExit(state, position) {
    if (state.minutesLeft <= 0) {
      const action = position.side === 'UP' ? 'SELL_UP' :
                     position.side === 'DOWN' ? 'SELL_DOWN' : 'SELL_BOTH';
      return { exit: true, action, reason: 'Settled' };
    }

    // 趋势反转时退出
    if (state.binancePriceChange !== undefined) {
      if (position.side === 'UP' && state.binancePriceChange < -0.2) {
        return { exit: true, action: 'SELL_UP', reason: 'Trend reversed' };
      }
      if (position.side === 'DOWN' && state.binancePriceChange > 0.2) {
        return { exit: true, action: 'SELL_DOWN', reason: 'Trend reversed' };
      }
    }

    return { exit: false };
  }
};

/**
 * 策略5: 做市商策略 (Market Making)
 * 在 bid/ask 之间挂单，赚取价差
 */
export const MarketMakingStrategy: Strategy = {
  name: 'Market Making',
  description: '在 bid-ask spread 中间挂单，双向获利',

  shouldEnter(state, position) {
    if (position) return { enter: false };

    // 计算 spread
    const upSpread = state.upAsk - state.upBid;
    const downSpread = state.downAsk - state.downBid;

    // spread 大于 3% 才有利可图
    if (upSpread > 0.03 && state.upAsk > 0.2 && state.upAsk < 0.8) {
      return {
        enter: true,
        action: 'BUY_UP',
        size: 20,
        reason: `UP Spread=${(upSpread * 100).toFixed(1)}%`
      };
    }

    if (downSpread > 0.03 && state.downAsk > 0.2 && state.downAsk < 0.8) {
      return {
        enter: true,
        action: 'BUY_DOWN',
        size: 20,
        reason: `DOWN Spread=${(downSpread * 100).toFixed(1)}%`
      };
    }

    return { enter: false };
  },

  shouldExit(state, position) {
    if (state.minutesLeft <= 1) {
      // 临近结算，对冲
      if (position.side === 'UP') {
        const hedgeCost = position.upEntryPrice + state.downAsk;
        if (hedgeCost < 1.0) {
          return { exit: false }; // 让 enter 处理
        }
        return { exit: true, action: 'SELL_UP', reason: 'Exit before settle' };
      }
      if (position.side === 'DOWN') {
        const hedgeCost = state.upAsk + position.downEntryPrice;
        if (hedgeCost < 1.0) {
          return { exit: false };
        }
        return { exit: true, action: 'SELL_DOWN', reason: 'Exit before settle' };
      }
    }

    // 快速获利退出
    if (position.side === 'UP') {
      const profit = state.upBid - position.upEntryPrice;
      if (profit > 0.015) { // 1.5% 即退
        return { exit: true, action: 'SELL_UP', reason: `Quick profit ${(profit * 100).toFixed(1)}%` };
      }
    }
    if (position.side === 'DOWN') {
      const profit = state.downBid - position.downEntryPrice;
      if (profit > 0.015) {
        return { exit: true, action: 'SELL_DOWN', reason: `Quick profit ${(profit * 100).toFixed(1)}%` };
      }
    }

    return { exit: false };
  }
};

const dipStrategyInstance = new DipArbitrageStrategy();

const canonicalStrategies = {
  spread: SpreadArbitrageStrategy,
  dip: dipStrategyInstance,
  timeDecay: TimeDecayStrategy,
  trend: TrendFollowingStrategy,
  marketMaking: MarketMakingStrategy,
} as const;

export const STRATEGY_CATALOG: Record<string, Strategy> = {
  spread: canonicalStrategies.spread,
  'spread-arb': canonicalStrategies.spread,
  dip: canonicalStrategies.dip,
  'dip-arb': canonicalStrategies.dip,
  time: canonicalStrategies.timeDecay,
  'time-decay': canonicalStrategies.timeDecay,
  trend: canonicalStrategies.trend,
  'trend-following': canonicalStrategies.trend,
  market: canonicalStrategies.marketMaking,
  'market-making': canonicalStrategies.marketMaking,
};

export const ALL_STRATEGIES = Array.from(new Set(Object.values(STRATEGY_CATALOG)));
