/**
 * WebSocket Connection Diagnostics Script
 *
 * 用于诊断 WebSocket 断线延迟问题
 *
 * Usage: npx ts-node scripts/diagnose-websocket.ts
 */

import { RealtimeServiceV2 } from '../src/services/realtime-service-v2';

// 配置
const TEST_DURATION_MS = 5 * 60 * 1000; // 5 分钟测试
const STATUS_INTERVAL_MS = 5000; // 每 5 秒输出状态
const TEST_ASSET_IDS = [
  '21742633143463906290569050155826241533067272736897614950488156847949938836455', // 示例 asset ID
];

// 统计数据
const stats = {
  startTime: Date.now(),
  connectionCount: 0,
  disconnectionCount: 0,
  errorCount: 0,
  maxReconnectReached: 0,
  orderbookUpdates: 0,
  priceUpdates: 0,
  lastOrderbookTime: 0,
  lastPriceTime: 0,
  dataGaps: [] as Array<{ start: number; end: number; duration: number }>,
  reconnectDelays: [] as number[],
};

let lastDataTime = Date.now();
let inGap = false;
let gapStart = 0;

function formatTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours > 0) {
    return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
  } else if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`;
  }
  return `${seconds}s`;
}

function formatTimestamp(ts: number): string {
  return new Date(ts).toLocaleTimeString();
}

function printStatus(realtime: RealtimeServiceV2): void {
  const now = Date.now();
  const elapsed = now - stats.startTime;
  const status = realtime.getConnectionStatus();
  const timeSinceLastData = now - Math.max(stats.lastOrderbookTime, stats.lastPriceTime);

  console.log('\n' + '='.repeat(60));
  console.log(`[${formatTimestamp(now)}] 运行时间: ${formatTime(elapsed)}`);
  console.log('='.repeat(60));

  // 连接状态
  console.log('\n📡 连接状态:');
  console.log(`  RTDS: ${status.rtds ? '✅ 已连接' : '❌ 断开'}`);
  console.log(`  CLOB: ${status.clob ? '✅ 已连接' : '❌ 断开'}`);
  console.log(`  整体: ${status.overall ? '✅ 完全连接' : '⚠️ 部分/未连接'}`);

  // 心跳状态
  console.log('\n💓 心跳状态:');
  console.log(`  上次 PONG: ${status.lastClobPong > 0 ? formatTime(now - status.lastClobPong) + ' 前' : '无'}`);
  console.log(`  上次数据: ${status.lastClobData > 0 ? formatTime(now - status.lastClobData) + ' 前' : '无'}`);
  console.log(`  丢失 PONG: ${status.missedPongs}/3`);

  // 重连状态
  console.log('\n🔄 重连状态:');
  console.log(`  重连尝试: ${status.reconnectAttempts}/10`);
  console.log(`  连接次数: ${stats.connectionCount}`);
  console.log(`  断开次数: ${stats.disconnectionCount}`);
  console.log(`  错误次数: ${stats.errorCount}`);

  // 数据统计
  console.log('\n📊 数据统计:');
  console.log(`  Orderbook 更新: ${stats.orderbookUpdates}`);
  console.log(`  Price 更新: ${stats.priceUpdates}`);
  console.log(`  距上次数据: ${formatTime(timeSinceLastData)}`);

  // 数据间隙
  if (stats.dataGaps.length > 0) {
    console.log('\n⚠️ 数据间隙 (>10秒):');
    const recentGaps = stats.dataGaps.slice(-5);
    recentGaps.forEach((gap, i) => {
      console.log(`  ${i + 1}. ${formatTimestamp(gap.start)} - ${formatTimestamp(gap.end)} (${formatTime(gap.duration)})`);
    });
    if (stats.dataGaps.length > 5) {
      console.log(`  ... 共 ${stats.dataGaps.length} 个间隙`);
    }
  }

  // 警告
  if (timeSinceLastData > 10000) {
    console.log('\n🚨 警告: 超过 10 秒无数据!');
  }
  if (status.missedPongs > 0) {
    console.log(`\n🚨 警告: 已丢失 ${status.missedPongs} 个 PONG 响应!`);
  }
}

function trackDataGap(): void {
  const now = Date.now();
  const timeSinceLastData = now - lastDataTime;

  // 检测数据间隙 (>10秒)
  if (timeSinceLastData > 10000 && !inGap) {
    inGap = true;
    gapStart = lastDataTime;
  }
}

function recordData(): void {
  const now = Date.now();

  if (inGap) {
    stats.dataGaps.push({
      start: gapStart,
      end: now,
      duration: now - gapStart,
    });
    console.log(`\n📉 数据间隙结束: ${formatTime(now - gapStart)}`);
    inGap = false;
  }

  lastDataTime = now;
}

async function main(): Promise<void> {
  console.log('🔍 WebSocket 连接诊断工具');
  console.log('='.repeat(60));
  console.log(`测试时长: ${formatTime(TEST_DURATION_MS)}`);
  console.log(`状态间隔: ${formatTime(STATUS_INTERVAL_MS)}`);
  console.log('');

  const realtime = new RealtimeServiceV2({ debug: true });

  // 连接事件
  realtime.on('clobConnected', () => {
    stats.connectionCount++;
    console.log(`\n✅ [${formatTimestamp(Date.now())}] CLOB 已连接 (第 ${stats.connectionCount} 次)`);
  });

  realtime.on('clobDisconnected', () => {
    stats.disconnectionCount++;
    console.log(`\n❌ [${formatTimestamp(Date.now())}] CLOB 断开连接 (第 ${stats.disconnectionCount} 次)`);
  });

  realtime.on('clobError', (error) => {
    stats.errorCount++;
    console.log(`\n🔥 [${formatTimestamp(Date.now())}] CLOB 错误: ${error}`);
  });

  realtime.on('clobMaxReconnectReached', () => {
    stats.maxReconnectReached++;
    console.log(`\n🛑 [${formatTimestamp(Date.now())}] 达到最大重连次数!`);
    console.log('   建议: 检查网络连接或手动调用 resetReconnectAttempts()');
  });

  // 数据事件
  realtime.on('orderbook', () => {
    stats.orderbookUpdates++;
    stats.lastOrderbookTime = Date.now();
    recordData();
  });

  realtime.on('price', () => {
    stats.priceUpdates++;
    stats.lastPriceTime = Date.now();
    recordData();
  });

  // 连接
  console.log('正在连接...');
  realtime.connect();

  // 等待连接
  await new Promise<void>((resolve) => {
    const checkConnection = setInterval(() => {
      if (realtime.isClobConnected()) {
        clearInterval(checkConnection);
        resolve();
      }
    }, 100);
  });

  console.log('连接成功，开始订阅...');

  // 订阅测试资产
  const subscription = realtime.subscribeClobMarket(TEST_ASSET_IDS, {
    onOrderbook: () => {},
    onPrice: () => {},
  });

  console.log(`已订阅 ${TEST_ASSET_IDS.length} 个资产`);

  // 定期输出状态
  const statusInterval = setInterval(() => {
    trackDataGap();
    printStatus(realtime);
  }, STATUS_INTERVAL_MS);

  // 测试结束
  setTimeout(() => {
    clearInterval(statusInterval);
    subscription.unsubscribe();
    realtime.disconnect();

    console.log('\n\n' + '='.repeat(60));
    console.log('📋 最终报告');
    console.log('='.repeat(60));
    console.log(`\n总运行时间: ${formatTime(Date.now() - stats.startTime)}`);
    console.log(`连接次数: ${stats.connectionCount}`);
    console.log(`断开次数: ${stats.disconnectionCount}`);
    console.log(`错误次数: ${stats.errorCount}`);
    console.log(`数据间隙: ${stats.dataGaps.length} 次`);

    if (stats.dataGaps.length > 0) {
      const totalGapTime = stats.dataGaps.reduce((sum, g) => sum + g.duration, 0);
      const maxGap = Math.max(...stats.dataGaps.map(g => g.duration));
      console.log(`\n数据间隙统计:`);
      console.log(`  总间隙时间: ${formatTime(totalGapTime)}`);
      console.log(`  最长间隙: ${formatTime(maxGap)}`);
      console.log(`  平均间隙: ${formatTime(totalGapTime / stats.dataGaps.length)}`);
    }

    console.log(`\nOrderbook 更新: ${stats.orderbookUpdates}`);
    console.log(`Price 更新: ${stats.priceUpdates}`);

    const uptime = (Date.now() - stats.startTime - stats.dataGaps.reduce((sum, g) => sum + g.duration, 0)) / (Date.now() - stats.startTime) * 100;
    console.log(`\n数据可用率: ${uptime.toFixed(2)}%`);

    process.exit(0);
  }, TEST_DURATION_MS);

  // 处理中断
  process.on('SIGINT', () => {
    console.log('\n\n收到中断信号，正在清理...');
    clearInterval(statusInterval);
    subscription.unsubscribe();
    realtime.disconnect();
    process.exit(0);
  });
}

main().catch(console.error);
