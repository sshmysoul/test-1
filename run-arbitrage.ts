#!/usr/bin/env npx tsx
/**
 * 双边套利策略运行脚本
 * 
 * 使用方法:
 *   POLY_PRIVKEY=0x... npx tsx run-arbitrage.ts
 * 
 * 参数:
 *   --scan-only    仅扫描，不执行交易
 *   --duration=N   运行时长（秒），默认 300
 *   --profit=N     最小利润率（百分比），默认 0.5
 *   --auto-clear   自动清理持仓（默认 false，仅显示计划）
 */

import { ArbitrageService } from './src/index.js';
import { CTFClient } from './src/index.js';
import { AuthorizationService } from './src/index.js';

const args = process.argv.slice(2);
const SCAN_ONLY = args.includes('--scan-only');
const DURATION = parseInt(args.find(a => a.startsWith('--duration='))?.split('=')[1] || '300');
const PROFIT_THRESHOLD = parseFloat(args.find(a => a.startsWith('--profit='))?.split('=')[1] || '0.5') / 100;
const AUTO_CLEAR = args.includes('--auto-clear');

// 最小余额要求（USDC）
const MIN_BALANCE_USDC = 10;

async function checkPrerequisites(privateKey: string, rpcUrl?: string): Promise<{ ok: boolean; errors: string[] }> {
  const errors: string[] = [];

  try {
    // 1. 检查授权状态
    console.log('🔍 检查授权状态...');
    const authService = new AuthorizationService({
      privateKey,
      rpcUrl: rpcUrl || 'https://polygon-rpc.com',
    });

    const allowances = await authService.checkAllAllowances();
    
    // 检查关键授权
    const requiredApprovals = [
      { name: 'USDC.e → CTF Exchange', approved: allowances.erc20.ctfExchange },
      { name: 'ERC1155 → CTF Exchange', approved: allowances.erc1155.ctfExchange },
    ];

    for (const req of requiredApprovals) {
      if (!req.approved) {
        errors.push(`缺少授权: ${req.name}`);
      }
    }

    if (errors.length > 0) {
      console.log('⚠️  授权检查失败:');
      errors.forEach(e => console.log(`   - ${e}`));
      console.log('   运行: npx tsx scripts/approve-erc1155.ts');
    } else {
      console.log('✅ 授权检查通过');
    }

    // 2. 检查余额
    console.log('🔍 检查余额...');
    const ctf = new CTFClient({
      privateKey,
      rpcUrl: rpcUrl || 'https://polygon-rpc.com',
    });

    const balance = await ctf.getUsdcBalance();
    const balanceNum = parseFloat(balance);

    if (balanceNum < MIN_BALANCE_USDC) {
      errors.push(`余额不足: $${balanceNum.toFixed(2)} < $${MIN_BALANCE_USDC} (最小要求)`);
      console.log(`⚠️  余额: $${balanceNum.toFixed(2)} (最小要求: $${MIN_BALANCE_USDC})`);
    } else {
      console.log(`✅ 余额: $${balanceNum.toFixed(2)}`);
    }

  } catch (error: any) {
    errors.push(`检查失败: ${error.message}`);
    console.error('❌ 检查过程出错:', error.message);
  }

  return { ok: errors.length === 0, errors };
}

async function main() {
  console.log('╔════════════════════════════════════════════════════════════════╗');
  console.log('║                   双边套利策略                                  ║');
  console.log('╚════════════════════════════════════════════════════════════════╝');
  console.log();

  const privateKey = process.env.POLY_PRIVKEY;
  
  if (!privateKey && !SCAN_ONLY) {
    console.log('❌ 错误: 未提供 POLY_PRIVKEY');
    console.log('   请设置: export POLY_PRIVKEY=0x你的私钥');
    console.log('   或使用 --scan-only 仅扫描模式\n');
    process.exit(1);
  }

  // ========== 前置检查 ==========
  if (!SCAN_ONLY && privateKey) {
    console.log('═══════════════════════════════════════════════════════════════');
    console.log('前置检查...');
    console.log('═══════════════════════════════════════════════════════════════\n');

    const checkResult = await checkPrerequisites(privateKey);
    
    if (!checkResult.ok) {
      console.log('\n❌ 前置检查失败，请修复以下问题:');
      checkResult.errors.forEach(e => console.log(`   - ${e}`));
      console.log('\n修复后重新运行。\n');
      process.exit(1);
    }
    console.log();
  }

  // ========== 初始化服务 ==========
  const arbService = new ArbitrageService({
    privateKey: SCAN_ONLY ? undefined : privateKey,
    
    // 核心参数
    profitThreshold: PROFIT_THRESHOLD,  // 最小利润率
    minTradeSize: 5,                    // 最小交易量 $5
    maxTradeSize: 100,                  // 最大交易量 $100
    autoExecute: !SCAN_ONLY && !!privateKey,
    enableLogging: true,
    
    // 执行安全
    sizeSafetyFactor: 0.8,              // 使用 80% 订单簿深度
    autoFixImbalance: true,             // 自动修复不平衡
    executionCooldown: 5000,            // 执行间隔 5 秒
    
    // Rebalancer 配置（重要！）
    enableRebalancer: !SCAN_ONLY && !!privateKey,
    minUsdcRatio: 0.2,                  // USDC 最低 20%
    maxUsdcRatio: 0.8,                  // USDC 最高 80%
    targetUsdcRatio: 0.5,               // 目标 50%
    imbalanceThreshold: 5,              // 不平衡阈值 5 tokens
    rebalanceInterval: 10000,           // 每 10 秒检查
    rebalanceCooldown: 60000,           // Rebalance 冷却 60 秒（关键！）
  });

  // ========== 事件监听 ==========
  let executionCount = 0;
  let failureCount = 0;
  let lastErrorTime = 0;
  const errorHistory: string[] = [];

  arbService.on('opportunity', (opp) => {
    console.log(`\n🎯 [${opp.type.toUpperCase()} ARB] ${opp.profitPercent.toFixed(2)}%`);
    console.log(`   策略: ${opp.description}`);
    console.log(`   推荐规模: $${opp.recommendedSize.toFixed(2)}`);
    console.log(`   预期利润: $${opp.estimatedProfit.toFixed(2)}`);
    if (SCAN_ONLY) {
      console.log(`   ⚠️ 扫描模式，未执行`);
    }
  });

  arbService.on('execution', (result) => {
    if (result.success) {
      executionCount++;
      console.log(`\n✅ 执行成功! (${executionCount})`);
      console.log(`   类型: ${result.type}`);
      console.log(`   规模: $${result.size.toFixed(2)}`);
      console.log(`   利润: $${result.profit.toFixed(2)}`);
      console.log(`   耗时: ${result.executionTimeMs}ms`);
    } else {
      failureCount++;
      lastErrorTime = Date.now();
      const errorMsg = `执行失败 (${failureCount}): ${result.error}`;
      errorHistory.push(errorMsg);
      if (errorHistory.length > 10) errorHistory.shift();
      console.log(`\n❌ ${errorMsg}`);
      
      // 如果连续失败过多，警告
      if (failureCount >= 5 && failureCount % 5 === 0) {
        console.log(`\n⚠️  警告: 已连续失败 ${failureCount} 次，请检查:`);
        console.log(`   - 网络连接`);
        console.log(`   - 授权状态`);
        console.log(`   - 余额是否充足`);
        console.log(`   - Gas 价格是否过高`);
      }
    }
  });

  arbService.on('rebalance', (result) => {
    if (result.success) {
      console.log(`\n🔄 Rebalance: ${result.action.type} $${result.action.amount.toFixed(2)}`);
      console.log(`   原因: ${result.action.reason}`);
    } else {
      console.log(`\n⚠️ Rebalance 失败: ${result.error}`);
    }
  });

  arbService.on('balanceUpdate', (balance) => {
    const total = balance.usdc + Math.min(balance.yesTokens, balance.noTokens);
    const usdcRatio = total > 0 ? (balance.usdc / total * 100) : 0;
    
    // 余额过低警告
    if (balance.usdc < MIN_BALANCE_USDC && total > 0) {
      console.log(`\n⚠️  余额警告: USDC=$${balance.usdc.toFixed(2)} < $${MIN_BALANCE_USDC}`);
    }
    
    console.log(`\n💰 余额: USDC=$${balance.usdc.toFixed(2)} (${usdcRatio.toFixed(1)}%), YES=${balance.yesTokens.toFixed(2)}, NO=${balance.noTokens.toFixed(2)}`);
  });

  arbService.on('error', (error) => {
    const errorMsg = error.message;
    errorHistory.push(`错误: ${errorMsg}`);
    if (errorHistory.length > 10) errorHistory.shift();
    console.error(`\n🚨 错误: ${errorMsg}`);
    
    // WebSocket 错误可能需要重连
    if (errorMsg.includes('WebSocket') || errorMsg.includes('connection')) {
      console.log('   💡 提示: WebSocket 连接问题，服务会自动重连');
    }
  });

  // ========== 步骤 1: 扫描市场 ==========
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('步骤 1: 扫描套利机会...');
  console.log('═══════════════════════════════════════════════════════════════\n');

  let scanResults;
  try {
    scanResults = await arbService.scanMarkets(
      { 
        minVolume24h: 5000,  // 最小交易量 $5000
        limit: 50,           // 最多扫描 50 个市场
      },
      PROFIT_THRESHOLD * 0.6  // 扫描时降低阈值到 60%
    );
  } catch (error: any) {
    console.error('❌ 扫描失败:', error.message);
    console.log('   可能原因:');
    console.log('   - API 连接问题');
    console.log('   - 网络超时');
    console.log('   - 服务暂时不可用');
    process.exit(1);
  }

  const opportunities = scanResults.filter(r => r.arbType !== 'none');

  console.log(`\n📊 扫描结果:`);
  console.log(`   - 总市场数: ${scanResults.length}`);
  console.log(`   - 套利机会: ${opportunities.length}\n`);

  if (opportunities.length > 0) {
    console.log('🔝 Top 5 套利机会:');
    console.log('┌──────────────────────────────────────────────────────────────────┐');
    for (const r of opportunities.slice(0, 5)) {
      const name = r.market.name.length > 45 ? r.market.name.slice(0, 45) + '...' : r.market.name;
      console.log(`│ ${name.padEnd(50)} │`);
      console.log(`│   ${r.arbType.toUpperCase()} +${r.profitPercent.toFixed(2)}%  ` +
                  `Size: ${r.availableSize.toFixed(0)}  Vol: $${r.volume24h.toLocaleString().padEnd(10)} │`);
      console.log(`├──────────────────────────────────────────────────────────────────┤`);
    }
    console.log('└──────────────────────────────────────────────────────────────────┘');
  }

  if (SCAN_ONLY) {
    console.log('\n✅ 扫描完成（仅扫描模式）');
    return;
  }

  if (opportunities.length === 0) {
    console.log('\n⚠️ 未找到套利机会');
    console.log('   建议：');
    console.log('   - 降低利润率阈值: --profit=0.3');
    console.log('   - 增加扫描市场数量');
    return;
  }

  // ========== 步骤 2: 启动套利 ==========
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('步骤 2: 启动套利监控...');
  console.log('═══════════════════════════════════════════════════════════════\n');

  const best = opportunities[0];
  console.log(`✅ 选择市场: ${best.market.name}`);
  console.log(`   类型: ${best.arbType.toUpperCase()}`);
  console.log(`   利润率: +${best.profitPercent.toFixed(2)}%\n`);

  try {
    await arbService.start(best.market);
  } catch (error: any) {
    console.error('❌ 启动失败:', error.message);
    console.log('   可能原因:');
    console.log('   - WebSocket 连接失败');
    console.log('   - 市场数据不可用');
    console.log('   - 交易服务初始化失败');
    process.exit(1);
  }

  // ========== 步骤 3: 运行 ==========
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log(`步骤 3: 运行 ${DURATION} 秒...`);
  console.log('═══════════════════════════════════════════════════════════════\n');
  console.log('监控中... (按 Ctrl+C 提前停止)\n');

  // 优雅关闭
  let stopped = false;
  const shutdown = async () => {
    if (stopped) return;
    stopped = true;
    console.log('\n\n停止中...');
    try {
      await cleanup();
    } catch (error: any) {
      console.error('清理过程出错:', error.message);
    }
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // 未捕获异常处理
  process.on('uncaughtException', async (error) => {
    console.error('\n❌ 未捕获异常:', error);
    await shutdown();
  });

  process.on('unhandledRejection', async (reason) => {
    console.error('\n❌ 未处理的 Promise 拒绝:', reason);
    await shutdown();
  });

  // 等待指定时长
  await new Promise(resolve => setTimeout(resolve, DURATION * 1000));

  // ========== 步骤 4: 清理 ==========
  async function cleanup() {
    console.log('\n═══════════════════════════════════════════════════════════════');
    console.log('步骤 4: 停止并清理持仓...');
    console.log('═══════════════════════════════════════════════════════════════\n');

    try {
      await arbService.stop();
    } catch (error: any) {
      console.error('停止服务失败:', error.message);
    }

    // 显示统计
    const stats = arbService.getStats();
    console.log('📊 运行统计:');
    console.log(`   - 检测到机会: ${stats.opportunitiesDetected}`);
    console.log(`   - 尝试执行: ${stats.executionsAttempted}`);
    console.log(`   - 成功执行: ${stats.executionsSucceeded}`);
    console.log(`   - 失败次数: ${failureCount}`);
    console.log(`   - 成功率: ${stats.executionsAttempted > 0 ? ((stats.executionsSucceeded / stats.executionsAttempted) * 100).toFixed(1) : 0}%`);
    console.log(`   - 总利润: $${stats.totalProfit.toFixed(2)}`);
    console.log(`   - 运行时长: ${(stats.runningTimeMs / 1000).toFixed(0)} 秒`);

    if (errorHistory.length > 0) {
      console.log(`\n⚠️  错误历史 (最近 ${errorHistory.length} 条):`);
      errorHistory.slice(-5).forEach(e => console.log(`   - ${e}`));
    }

    // 清理持仓
    if (privateKey) {
      console.log('\n🧹 检查持仓...');
      try {
        const clearResult = await arbService.clearPositions(best.market, AUTO_CLEAR);

        console.log(`\n持仓状态:`);
        console.log(`   - 市场状态: ${clearResult.marketStatus}`);
        console.log(`   - YES 余额: ${clearResult.yesBalance.toFixed(4)}`);
        console.log(`   - NO 余额: ${clearResult.noBalance.toFixed(4)}`);
        console.log(`   - ${AUTO_CLEAR ? '已回收' : '预计回收'}: $${clearResult.totalUsdcRecovered.toFixed(2)}`);

        if (clearResult.actions.length > 0) {
          if (AUTO_CLEAR) {
            console.log(`\n✅ 已执行清理操作:`);
            clearResult.actions.forEach(action => {
              const status = action.success ? '✅' : '❌';
              console.log(`   ${status} ${action.type}: ${action.amount.toFixed(4)} → $${action.usdcResult.toFixed(2)}`);
              if (!action.success && action.error) {
                console.log(`      错误: ${action.error}`);
              }
            });
          } else {
            console.log(`\n计划操作:`);
            clearResult.actions.forEach(action => {
              console.log(`   - ${action.type}: ${action.amount.toFixed(4)} → ~$${action.usdcResult.toFixed(2)}`);
            });
            console.log('\n💡 提示: 使用 --auto-clear 参数自动清理持仓');
          }
        }
      } catch (error: any) {
        console.error('清理持仓失败:', error.message);
        console.log('   建议手动检查并清理持仓');
      }
    }

    console.log('\n✅ 完成!');
  }

  await cleanup();
}

main().catch((error) => {
  console.error('❌ 运行失败:', error);
  console.error(error.stack);
  process.exit(1);
});
