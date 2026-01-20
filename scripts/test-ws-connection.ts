#!/usr/bin/env tsx
/**
 * Simple WebSocket connection test
 */

import WebSocket from 'ws';

const CLOB_WS_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';

console.log('Testing WebSocket connection to:', CLOB_WS_URL);
console.log('Timestamp:', new Date().toISOString());

const ws = new WebSocket(CLOB_WS_URL);

ws.on('open', () => {
  console.log('✅ WebSocket CONNECTED successfully!');
  console.log('Sending test subscription...');

  // Send a test subscription
  ws.send(JSON.stringify({
    type: 'subscribe',
    markets: [],
  }));

  // Close after 5 seconds
  setTimeout(() => {
    console.log('Test complete, closing connection');
    ws.close();
  }, 5000);
});

ws.on('message', (data) => {
  console.log('📨 Received message:', data.toString().substring(0, 200));
});

ws.on('error', (error) => {
  console.error('❌ WebSocket ERROR:', error.message);
  console.error('Error details:', error);
});

ws.on('close', (code, reason) => {
  console.log(`🔌 WebSocket CLOSED - Code: ${code}, Reason: ${reason || '(none)'}`);
  process.exit(code === 1000 ? 0 : 1);
});

// Timeout after 10 seconds
setTimeout(() => {
  console.error('⏰ Connection timeout after 10 seconds');
  ws.close();
  process.exit(1);
}, 10000);
