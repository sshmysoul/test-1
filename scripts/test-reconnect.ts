/**
 * WebSocket Reconnection Test
 *
 * 测试指数退避重连机制
 *
 * Usage: npx ts-node scripts/test-reconnect.ts
 */

import { RealtimeServiceV2 } from '../src/services/realtime-service-v2';

async function main(): Promise<void> {
  console.log('🔄 WebSocket 重连测试');
  console.log('='.repeat(50));
  console.log('');
  console.log('测试步骤:');
  console.log('1. 连接 WebSocket');
  console.log('2. 等待连接成功');
  console.log('3. 手动断开网络 (如: 关闭 WiFi 或运行以下命令)');
  console.log('   macOS: sudo ifconfig en0 down');
  console.log('   恢复:  sudo ifconfig en0 up');
  console.log('4. 观察重连行为');
  console.log('');
  console.log('期望行为:');
  console.log('- 指数退避: 1s → 2s → 4s → 8s → 16s → 30s (最大)');
  console.log('- 最多 10 次重试');
  console.log('- 3 次 PING 无响应后强制重连');
  console.log('');
  console.log('='.repeat(50));
  console.log('');

  const realtime = new RealtimeServiceV2({ debug: true });

  let lastStatusTime = Date.now();
  let reconnectStart = 0;

  // 连接事件
  realtime.on('clobConnected', () => {
    const now = Date.now();
    if (reconnectStart > 0) {
      console.log(`\n✅ 重连成功! 耗时: ${((now - reconnectStart) / 1000).toFixed(1)}s`);
      reconnectStart = 0;
    } else {
      console.log('\n✅ 初始连接成功');
    }
    console.log(`   状态: ${JSON.stringify(realtime.getConnectionStatus(), null, 2)}`);
  });

  realtime.on('clobDisconnected', () => {
    reconnectStart = Date.now();
    console.log(`\n❌ 连接断开 [${new Date().toLocaleTimeString()}]`);
    console.log('   等待重连...');
  });

  realtime.on('clobError', (error) => {
    console.log(`\n🔥 错误: ${error}`);
  });

  realtime.on('clobMaxReconnectReached', () => {
    console.log('\n🛑 达到最大重连次数 (10次)');
    console.log('   调用 resetReconnectAttempts() 可以重新开始重连');

    // 演示重置
    setTimeout(() => {
      console.log('\n🔄 自动重置重连计数...');
      realtime.resetReconnectAttempts();
    }, 5000);
  });

  // 定期输出状态
  setInterval(() => {
    const status = realtime.getConnectionStatus();
    const now = Date.now();

    // 只在有变化或每 30 秒输出一次
    if (status.missedPongs > 0 || status.reconnectAttempts > 0 || now - lastStatusTime > 30000) {
      lastStatusTime = now;
      console.log(`\n📊 [${new Date().toLocaleTimeString()}] 状态:`);
      console.log(`   CLOB: ${status.clob ? '✅' : '❌'}`);
      console.log(`   丢失 PONG: ${status.missedPongs}/3`);
      console.log(`   重连尝试: ${status.reconnectAttempts}/10`);

      if (status.lastClobData > 0) {
        console.log(`   上次数据: ${((now - status.lastClobData) / 1000).toFixed(1)}s 前`);
      }
      if (status.lastClobPong > 0) {
        console.log(`   上次 PONG: ${((now - status.lastClobPong) / 1000).toFixed(1)}s 前`);
      }
    }
  }, 5000);

  // 连接
  console.log('正在连接...');
  realtime.connect();

  // 保持运行
  process.on('SIGINT', () => {
    console.log('\n\n正在断开...');
    realtime.disconnect();
    process.exit(0);
  });
}

main().catch(console.error);
