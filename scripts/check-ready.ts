#!/usr/bin/env npx tsx
/**
 * 检查实盘交易准备状态
 */
import { ethers } from 'ethers';
import { PolymarketSDK } from '../src/index.js';

const POLYGON_RPC = 'https://polygon-rpc.com';

async function main() {
  const privateKey = process.env.POLY_PRIVKEY || process.env.PRIVATE_KEY;

  if (!privateKey) {
    console.log('❌ 未设置私钥');
    console.log('请运行: export POLY_PRIVKEY=0x你的私钥');
    process.exit(1);
  }

  console.log('🔍 检查实盘交易准备状态...\n');

  // 从私钥获取地址
  const wallet = new ethers.Wallet(privateKey);
  const address = wallet.address;
  console.log(`📍 钱包地址: ${address}\n`);

  // 检查 POL 余额
  console.log('⛽ Gas (POL) 检查:');
  try {
    const provider = new ethers.providers.JsonRpcProvider(POLYGON_RPC);
    const nativeBalance = await provider.getBalance(address);
    const polBalance = parseFloat(ethers.utils.formatEther(nativeBalance));
    console.log(`   POL 余额: ${polBalance.toFixed(4)} POL`);

    if (polBalance < 0.1) {
      console.log('   ⚠️  POL 余额较低，建议充值一些用于 Gas');
    } else {
      console.log('   ✅ Gas 充足');
    }
  } catch (e: any) {
    console.log(`   ❌ 检查失败: ${e.message}`);
  }

  // 检查 USDC.e 余额
  console.log('\n💰 USDC.e 检查:');
  try {
    const provider = new ethers.providers.JsonRpcProvider(POLYGON_RPC);
    const USDC_E_ADDRESS = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
    const erc20Abi = [
      'function balanceOf(address) view returns (uint256)',
      'function allowance(address owner, address spender) view returns (uint256)',
    ];
    const usdce = new ethers.Contract(USDC_E_ADDRESS, erc20Abi, provider);

    const balance = await usdce.balanceOf(address);
    const balanceUsd = parseFloat(ethers.utils.formatUnits(balance, 6));
    console.log(`   USDC.e 余额: $${balanceUsd.toFixed(2)}`);

    if (balanceUsd < 10) {
      console.log('   ⚠️  USDC.e 余额较低');
    } else {
      console.log('   ✅ 余额充足');
    }

    // 检查对 CTF Exchange 的授权
    const CTF_EXCHANGE = '0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E';
    const NEG_RISK_CTF_EXCHANGE = '0xC5d563A36AE78145C45a50134d48A1215220f80a';

    const allowanceCTF = await usdce.allowance(address, CTF_EXCHANGE);
    const allowanceNegRisk = await usdce.allowance(address, NEG_RISK_CTF_EXCHANGE);

    const allowanceCTFUsd = parseFloat(ethers.utils.formatUnits(allowanceCTF, 6));
    const allowanceNegRiskUsd = parseFloat(ethers.utils.formatUnits(allowanceNegRisk, 6));

    console.log(`   CTF Exchange 授权: $${allowanceCTFUsd > 1e10 ? '无限' : allowanceCTFUsd.toFixed(2)}`);
    console.log(`   NegRisk 授权:      $${allowanceNegRiskUsd > 1e10 ? '无限' : allowanceNegRiskUsd.toFixed(2)}`);

    if (allowanceNegRiskUsd < balanceUsd) {
      console.log('   ⚠️  NegRisk 授权不足，需要授权');
      console.log('   运行: pnpm exec tsx scripts/approvals/approve-neg-risk.ts');
    } else {
      console.log('   ✅ 授权充足');
    }
  } catch (e: any) {
    console.log(`   ❌ 检查失败: ${e.message}`);
  }

  // 测试 CLOB API 连接
  console.log('\n🔗 API 连接检查:');
  try {
    const sdk = new PolymarketSDK({ privateKey });
    await sdk.start();

    const result = await sdk.tradingService.getBalanceAllowance('COLLATERAL');
    const balance = parseFloat(result.balance) / 1e6;
    const allowanceRaw = parseFloat(result.allowance);

    console.log(`   CLOB API 余额:  $${balance.toFixed(2)}`);
    console.log(`   CLOB API 授权:  ${isNaN(allowanceRaw) || allowanceRaw > 1e15 ? '无限' : '$' + (allowanceRaw / 1e6).toFixed(2)}`);
    console.log('   ✅ API 连接正常');

    sdk.stop();
  } catch (e: any) {
    console.log(`   ❌ API 连接失败: ${e.message}`);
    console.log('   这可能是首次使用此钱包，需要先在 Polymarket 网站注册');
  }

  console.log('\n' + '='.repeat(50));
  console.log('准备就绪后，运行实盘:');
  console.log('  pnpm run tui:spread --live --size=10 --max-exposure=50');
  console.log('='.repeat(50));
}

main().catch(console.error);
