#!/usr/bin/env npx tsx
/**
 * 测试 Polymarket API 延迟
 */

import { PolymarketSDK } from '../src/index.js';

async function testRestLatency(sdk: PolymarketSDK, iterations = 5) {
  console.log('\n📡 REST API 延迟测试...\n');

  const latencies: number[] = [];

  for (let i = 0; i < iterations; i++) {
    const start = Date.now();
    try {
      // 获取市场列表
      await sdk.markets.getClobMarkets();
      const latency = Date.now() - start;
      latencies.push(latency);
      console.log(`  请求 ${i + 1}: ${latency}ms`);
    } catch (e: any) {
      console.log(`  请求 ${i + 1}: 失败 - ${e.message}`);
    }
    // 间隔一下避免限流
    await new Promise(r => setTimeout(r, 500));
  }

  if (latencies.length > 0) {
    const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    const min = Math.min(...latencies);
    const max = Math.max(...latencies);
    console.log(`\n  平均: ${avg.toFixed(0)}ms | 最小: ${min}ms | 最大: ${max}ms`);
  }

  return latencies;
}

async function testWebSocketLatency(sdk: PolymarketSDK) {
  console.log('\n🔌 WebSocket 连接测试...\n');

  const connectStart = Date.now();
  sdk.connect();

  try {
    await sdk.waitForConnection(10_000);
    const connectTime = Date.now() - connectStart;
    console.log(`  连接耗时: ${connectTime}ms`);

    // 订阅一个市场测试数据到达时间
    console.log('\n  等待首条数据...');

    const { markets } = await sdk.markets.getClobMarkets();
    if (markets.length > 0) {
      const market = markets[0];
      const tokenIds = market.tokens?.map((t: any) => t.token_id).filter(Boolean) || [];

      if (tokenIds.length === 0) {
        console.log('  没有找到可订阅的 token');
        return connectTime;
      }

      console.log(`  订阅 ${tokenIds.length} 个 token...`);
      const dataStart = Date.now();
      let firstDataTime = 0;

      const sub = sdk.realtime.subscribeMarkets(tokenIds, {
        onOrderbook: () => {
          if (firstDataTime === 0) {
            firstDataTime = Date.now() - dataStart;
            console.log(`  首条数据到达: ${firstDataTime}ms`);
          }
        },
      });

      // 等待最多 10 秒
      await new Promise(r => setTimeout(r, 10_000));
      sub.unsubscribe();

      if (firstDataTime === 0) {
        console.log('  未收到数据（可能市场不活跃）');
      }
    }

    return connectTime;
  } catch (e: any) {
    console.log(`  连接失败: ${e.message}`);
    return -1;
  }
}

async function testNetworkLatency() {
  console.log('\n🌐 网络延迟测试 (ping)...\n');

  const endpoints = [
    { name: 'Polymarket CLOB', url: 'https://clob.polymarket.com' },
    { name: 'Polymarket Gamma', url: 'https://gamma-api.polymarket.com' },
    { name: 'Polygon RPC', url: 'https://polygon-rpc.com' },
  ];

  for (const endpoint of endpoints) {
    const latencies: number[] = [];

    for (let i = 0; i < 3; i++) {
      const start = Date.now();
      try {
        await fetch(endpoint.url, { method: 'HEAD' });
        latencies.push(Date.now() - start);
      } catch {
        // ignore
      }
    }

    if (latencies.length > 0) {
      const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
      console.log(`  ${endpoint.name}: ${avg.toFixed(0)}ms`);
    } else {
      console.log(`  ${endpoint.name}: 无法连接`);
    }
  }
}

async function main() {
  console.log('═'.repeat(50));
  console.log('       Polymarket 延迟测试');
  console.log('═'.repeat(50));

  // 网络延迟
  await testNetworkLatency();

  // SDK 初始化
  const sdk = new PolymarketSDK();

  // REST API 延迟
  await testRestLatency(sdk);

  // WebSocket 延迟
  await testWebSocketLatency(sdk);

  console.log('\n═'.repeat(50));
  console.log('测试完成');
  console.log('═'.repeat(50));

  console.log('\n💡 建议:');
  console.log('  - REST 延迟 > 200ms → 考虑用美国云服务器');
  console.log('  - WebSocket 连接慢 → 网络不稳定');
  console.log('  - 部署到 AWS us-east-1 可降低延迟到 10-50ms');

  sdk.stop();
  process.exit(0);
}

main().catch(console.error);
