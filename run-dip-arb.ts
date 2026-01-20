import { PolymarketSDK } from './src/index.js';

async function main() {
  // 监控模式：使用虚拟私钥（不会实际交易）
  const privateKey = process.env.POLYMARKET_PRIVATE_KEY || '0x' + '1'.repeat(64);
  const isMonitorMode = !process.env.POLYMARKET_PRIVATE_KEY;

  if (isMonitorMode) {
    console.log('👀 监控模式（不会实际交易）\n');
    console.log('   如需实际交易，请设置: export POLYMARKET_PRIVATE_KEY=0x你的私钥\n');
  } else {
    console.log('💰 交易模式（会实际执行订单）\n');
  }

  console.log('🚀 启动 DipArb 策略...\n');

  // 1. 创建 SDK
  const sdk = await PolymarketSDK.create({
    privateKey,
  });

  // 2. 配置策略参数（保守设置）
  sdk.dipArb.updateConfig({
    shares: 10,                // 每次交易 10 份
    sumTarget: 0.95,           // 总成本 <= 0.95 才执行 Leg2
    slidingWindowMs: 3000,     // 3秒滑动窗口
    dipThreshold: 0.30,        // 30% 暴跌阈值
    leg2TimeoutSeconds: 180,   // 3分钟超时止损
    autoExecute: !isMonitorMode,  // 监控模式不执行交易
    autoMerge: true,           // 完成后自动 merge
    debug: true,               // 开启内部日志，显示实时价格
  });

  console.log('📋 策略配置:');
  console.log('   - shares: 10');
  console.log('   - sumTarget: 0.95 (5%+ 利润)');
  console.log('   - dipThreshold: 30%');
  console.log('   - slidingWindow: 3秒');
  console.log('   - leg2Timeout: 180s');
  console.log('   - autoExecute:', !isMonitorMode);
  console.log('   - autoMerge: true\n');

  // ========== 事件监听（带清晰描述） ==========

  // 事件1: 市场启动
  sdk.dipArb.on('started', (market) => {
    console.log('\n' + '='.repeat(60));
    console.log('[事件: STARTED] 开始监控市场');
    console.log('='.repeat(60));
    console.log('   市场名称:', market.name);
    console.log('   底层资产:', market.underlying);
    console.log('   结束时间:', market.endTime.toLocaleString());
  });

  // 事件2: 新轮次开始
  sdk.dipArb.on('newRound', (event) => {
    console.log('\n' + '-'.repeat(60));
    console.log('[事件: NEW_ROUND] 新交易轮次开始');
    console.log('-'.repeat(60));
    console.log('   轮次ID:', event.roundId.slice(0, 40) + '...');
    console.log('   Price to Beat:', event.priceToBeat > 0 ? `$${event.priceToBeat.toFixed(2)}` : '未知');
    console.log('   UP 开盘价:', event.upOpen.toFixed(4));
    console.log('   DOWN 开盘价:', event.downOpen.toFixed(4));
    console.log('   说明: 等待3秒内30%暴跌触发Leg1...');
  });

  // 事件3: 检测到信号
  sdk.dipArb.on('signal', (signal) => {
    console.log('\n' + '⚡'.repeat(30));
    if (signal.type === 'leg1') {
      console.log('[事件: SIGNAL] 检测到 Leg1 暴跌信号!');
      console.log('⚡'.repeat(30));
      console.log('   暴跌侧:', signal.dipSide);
      console.log('   暴跌幅度:', (signal.dropPercent * 100).toFixed(1) + '%');
      console.log('   当前价格:', signal.currentPrice.toFixed(4));
      console.log('   目标买入价:', signal.targetPrice.toFixed(4));
      console.log('   对手侧价格:', signal.oppositeAsk.toFixed(4));
      console.log('   预估总成本:', signal.estimatedTotalCost.toFixed(4));
      console.log('   预估利润率:', (signal.estimatedProfitRate * 100).toFixed(2) + '%');
      console.log('   信号来源:', signal.source);
    } else {
      console.log('[事件: SIGNAL] 检测到 Leg2 对冲信号!');
      console.log('⚡'.repeat(30));
      console.log('   对冲侧:', signal.hedgeSide);
      console.log('   当前价格:', signal.currentPrice.toFixed(4));
      console.log('   Leg1 价格:', signal.leg1.price.toFixed(4));
      console.log('   总成本:', signal.totalCost.toFixed(4), signal.totalCost <= 0.95 ? '✅ <= 0.95' : '❌ > 0.95');
      console.log('   预期利润率:', (signal.expectedProfitRate * 100).toFixed(2) + '%');
    }
  });

  // 事件4: 交易执行结果
  sdk.dipArb.on('execution', (result) => {
    console.log('\n' + '💰'.repeat(30));
    console.log(`[事件: EXECUTION] ${result.leg.toUpperCase()} 交易${result.success ? '成功' : '失败'}`);
    console.log('💰'.repeat(30));
    if (result.success) {
      console.log('   交易侧:', result.side);
      console.log('   成交价格:', result.price?.toFixed(4));
      console.log('   成交份额:', result.shares);
      console.log('   订单ID:', result.orderId?.slice(0, 20) + '...');
    } else {
      console.log('   ❌ 错误:', result.error);
    }
    console.log('   执行耗时:', result.executionTimeMs + 'ms');
  });

  // 事件5: 轮次完成
  sdk.dipArb.on('roundComplete', (result) => {
    console.log('\n' + '🎉'.repeat(30));
    console.log('[事件: ROUND_COMPLETE] 交易轮次完成');
    console.log('🎉'.repeat(30));
    console.log('   状态:', result.status);
    if (result.leg1) {
      console.log('   Leg1:', result.leg1.side, '@', result.leg1.price.toFixed(4));
    }
    if (result.leg2) {
      console.log('   Leg2:', result.leg2.side, '@', result.leg2.price.toFixed(4));
    }
    if (result.totalCost !== undefined) {
      console.log('   总成本:', result.totalCost.toFixed(4));
    }
    if (result.profit !== undefined) {
      console.log('   💰 利润: $' + result.profit.toFixed(4));
      console.log('   💰 利润率:', ((result.profitRate || 0) * 100).toFixed(2) + '%');
    }
    if (result.merged) {
      console.log('   ✅ 已自动 merge 回 USDC.e');
    }
  });

  // 事件6: 价格更新
  sdk.dipArb.on('priceUpdate', (event) => {
    // 只在价格变化超过1%时打印
    const change = Math.abs(event.changePercent);
    if (change > 1) {
      console.log(`[价格] ${event.underlying}: $${event.value.toFixed(2)} (${event.changePercent >= 0 ? '+' : ''}${event.changePercent.toFixed(2)}% vs 基准)`);
    }
  });

  // 事件7: 市场轮转
  sdk.dipArb.on('rotate', (event) => {
    console.log('\n' + '🔄'.repeat(30));
    console.log('[事件: ROTATE] 切换到新市场');
    console.log('🔄'.repeat(30));
    console.log('   原因:', event.reason === 'marketEnded' ? '市场已结束' : event.reason);
    if (event.previousMarket) {
      console.log('   旧市场:', event.previousMarket.slice(0, 30) + '...');
    }
    console.log('   新市场:', event.newMarket.slice(0, 30) + '...');
  });

  // 事件8: 结算完成
  sdk.dipArb.on('settled', (result) => {
    console.log('\n' + '💵'.repeat(30));
    console.log('[事件: SETTLED] 持仓结算完成');
    console.log('💵'.repeat(30));
    console.log('   策略:', result.strategy);
    console.log('   成功:', result.success ? '✅' : '❌');
    if (result.amountReceived) {
      console.log('   收到金额: $' + result.amountReceived.toFixed(2));
    }
    if (result.txHash) {
      console.log('   交易哈希:', result.txHash.slice(0, 20) + '...');
    }
    if (result.error) {
      console.log('   错误:', result.error);
    }
  });

  // 事件9: 错误
  sdk.dipArb.on('error', (error) => {
    console.log('\n' + '❌'.repeat(30));
    console.log('[事件: ERROR] 发生错误');
    console.log('❌'.repeat(30));
    console.log('   错误信息:', error.message);
  });

  // 4. 启用自动轮转
  sdk.dipArb.enableAutoRotate({
    enabled: true,
    underlyings: ['ETH'],      // 监控 ETH 市场
    duration: '15m',
    autoSettle: true,
    settleStrategy: 'redeem',
    redeemWaitMinutes: 5,
  });

  console.log('🔄 自动轮转: 已启用 (ETH 15m)\n');

  // 5. 扫描并启动市场
  console.log('🔍 扫描可用市场...');
  const market = await sdk.dipArb.findAndStart({
    coin: 'ETH',
    preferDuration: '15m',
  });

  if (market) {
    console.log('\n✅ 已启动监控:');
    console.log('   市场:', market.name);
    console.log('   Condition ID:', market.conditionId.slice(0, 30) + '...');
    console.log('   结束时间:', market.endTime.toLocaleString());
    console.log('   底层资产:', market.underlying);
    console.log('   时长:', market.durationMinutes + '分钟');
  } else {
    console.log('❌ 未找到合适的市场，请稍后重试');
    sdk.stop();
    process.exit(1);
  }

  // 6. 定期打印统计和订单簿状态
  console.log('\n🚀 策略运行中... 按 Ctrl+C 停止\n');
  console.log('='.repeat(60));
  console.log('日志说明:');
  console.log('  [事件: XXX] = SDK 触发的事件');
  console.log('  [订单簿]    = 每10秒的价格快照');
  console.log('  [统计]      = 每分钟的运行统计');
  console.log('='.repeat(60));

  // 订单簿价格由 DipArb 内部 debug 日志打印 ([DipArb] 📊 Orderbook: ...)
  // 这里只打印轮次状态
  setInterval(() => {
    const round = sdk.dipArb.getCurrentRound();
    if (!round) return;

    const config = sdk.dipArb.getConfig();
    const phase = round.phase;
    const elapsed = Math.floor((Date.now() - round.startTime) / 1000);

    if (phase === 'leg1_filled' && round.leg1) {
      const leg1Time = round.leg1.timestamp;
      const waitingLeg2 = Math.floor((Date.now() - leg1Time) / 1000);
      const leg1Price = round.leg1.price;
      const needPrice = (config.sumTarget - leg1Price).toFixed(3);
      console.log(`\n⏳ [等待Leg2] Leg1=${round.leg1.side}@${leg1Price.toFixed(3)} | 需要对手价<=${needPrice} | ${waitingLeg2}s/${config.leg2TimeoutSeconds}s超时`);
    }
  }, 15000);

  // 每分钟打印统计
  setInterval(() => {
    const stats = sdk.dipArb.getStats();
    const runningMins = Math.floor(stats.runningTimeMs / 60000);

    console.log('\n' + '-'.repeat(40));
    console.log(`[统计] ${new Date().toLocaleTimeString()}`);
    console.log('-'.repeat(40));
    console.log(`   运行时间: ${runningMins}分钟`);
    console.log(`   监控轮次: ${stats.roundsMonitored}`);
    console.log(`   检测信号: ${stats.signalsDetected}`);
    console.log(`   Leg1成交: ${stats.leg1Filled}`);
    console.log(`   Leg2成交: ${stats.leg2Filled}`);
    console.log(`   成功轮次: ${stats.roundsSuccessful}`);
    console.log(`   过期轮次: ${stats.roundsExpired}`);
    console.log(`   总利润: $${stats.totalProfit.toFixed(2)}`);

    const round = stats.currentRound;
    if (round) {
      console.log(`   当前阶段: ${round.phase}`);
      if (round.leg1) {
        console.log(`   Leg1持仓: ${round.leg1.side} @ ${round.leg1.price.toFixed(4)}`);
      }
    }
  }, 60000);

  // 7. 优雅退出
  process.on('SIGINT', async () => {
    console.log('\n\n' + '⏹️'.repeat(30));
    console.log('[事件: SHUTDOWN] 正在停止...');
    console.log('⏹️'.repeat(30));

    const stats = sdk.dipArb.getStats();
    console.log('\n📊 最终统计:');
    console.log(`   总运行时间: ${Math.floor(stats.runningTimeMs / 60000)}分钟`);
    console.log(`   监控轮次: ${stats.roundsMonitored}`);
    console.log(`   成功轮次: ${stats.roundsSuccessful}`);
    console.log(`   总利润: $${stats.totalProfit.toFixed(2)}`);

    await sdk.dipArb.stop();
    sdk.stop();
    console.log('✅ 已停止');
    process.exit(0);
  });
}

main().catch((error) => {
  console.error('❌ 启动失败:', error);
  process.exit(1);
});
