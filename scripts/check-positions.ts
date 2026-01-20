#!/usr/bin/env npx tsx
/**
 * 查看当前持仓和待结算余额
 */

import { PolymarketSDK } from '../src/index.js';

async function main() {
  const privateKey = process.env.POLY_PRIVKEY || process.env.PRIVATE_KEY;

  if (!privateKey) {
    console.log('❌ 未设置私钥');
    console.log('请运行: export POLY_PRIVKEY=0x你的私钥');
    process.exit(1);
  }

  const sdk = new PolymarketSDK({ privateKey });
  await sdk.start();

  const address = sdk.tradingService['wallet'].address;
  console.log(`📍 钱包: ${address}\n`);

  // 获取 CLOB 余额
  try {
    const { balance, allowance } = await sdk.tradingService.getBalanceAllowance('COLLATERAL');
    const balanceNum = parseFloat(balance) / 1e6;
    console.log(`💰 CLOB 可用余额: $${balanceNum.toFixed(2)}\n`);
  } catch (e) {
    console.log('无法获取 CLOB 余额\n');
  }

  // 获取所有持仓
  console.log('📋 查询持仓中...\n');
  const positions = await sdk.wallets.getWalletPositions(address);

  if (positions.length === 0) {
    console.log('没有持仓');
    sdk.stop();
    return;
  }

  // 分类持仓
  const active: any[] = [];
  const redeemable: any[] = [];
  const other: any[] = [];

  for (const pos of positions) {
    if (pos.size <= 0) continue;

    const p = pos as any;
    const title = p.title || p.question || p.market?.question || '';
    const slug = p.slug || p.market?.slug || '';

    // 检查是否是 15 分钟市场
    const is15m = slug.includes('updown-15m') || slug.includes('-15m-') || /\d{10}$/.test(slug);

    if (is15m) {
      // 检查是否可赎回 (已结算)
      if (p.curPrice === 1 || p.curPrice === 0) {
        redeemable.push(pos);
      } else {
        active.push(pos);
      }
    } else {
      other.push(pos);
    }
  }

  // 显示活跃的 15 分钟持仓
  if (active.length > 0) {
    console.log('🟢 活跃的 15 分钟市场持仓:');
    console.log('─'.repeat(60));
    let totalValue = 0;
    for (const pos of active) {
      const p = pos as any;
      const title = p.title || p.outcome || '';
      const slug = p.slug || p.market?.slug || '';
      const value = pos.size * (pos.curPrice || pos.avgPrice);
      totalValue += value;
      console.log(`  ${title || slug}`);
      console.log(`    数量: ${pos.size} | 均价: $${pos.avgPrice.toFixed(2)} | 现价: $${(pos.curPrice || 0).toFixed(2)} | 价值: $${value.toFixed(2)}`);
    }
    console.log(`  总价值: $${totalValue.toFixed(2)}\n`);
  }

  // 显示可赎回的持仓
  if (redeemable.length > 0) {
    console.log('💵 可赎回 (已结算):');
    console.log('─'.repeat(60));
    let totalRedeemable = 0;
    for (const pos of redeemable) {
      const p = pos as any;
      const title = p.title || p.outcome || '';
      const slug = p.slug || p.market?.slug || '';
      const value = pos.size * (pos.curPrice || 0);
      totalRedeemable += value;
      console.log(`  ${title || slug}`);
      console.log(`    数量: ${pos.size} | 结果: ${pos.curPrice === 1 ? '✅ 胜出' : '❌ 失败'} | 可赎回: $${value.toFixed(2)}`);
    }
    console.log(`  总可赎回: $${totalRedeemable.toFixed(2)}\n`);
  }

  // 显示其他持仓
  if (other.length > 0) {
    console.log('📦 其他持仓:');
    console.log('─'.repeat(60));
    for (const pos of other) {
      const p = pos as any;
      const title = p.title || p.question || p.market?.question || '';
      console.log(`  ${title.slice(0, 50)}...`);
      console.log(`    ${pos.outcome} | ${pos.size} shares @ $${pos.avgPrice.toFixed(2)}`);
    }
    console.log();
  }

  // 汇总
  console.log('═'.repeat(60));
  console.log('汇总:');
  console.log(`  活跃 15m 持仓: ${active.length} 个`);
  console.log(`  可赎回持仓: ${redeemable.length} 个`);
  console.log(`  其他持仓: ${other.length} 个`);

  sdk.stop();
}

main().catch(console.error);
