/**
 * Test script for CLOB WebSocket connection
 * Usage: npx tsx scripts/test-clob-ws.ts
 */

import { WebSocket } from 'ws';

// Try different endpoints
const CLOB_WS_URLS = [
  'wss://ws-subscriptions-clob.polymarket.com/ws/market',
  'wss://ws-subscriptions-clob.polymarket.com/ws/',
  'wss://ws-live-data.polymarket.com',
];

// A known active market token ID (BTC price market)
const TEST_ASSET_ID = '21742633143463906290569050155826241533067272736897614950488156847949938836455';

async function testEndpoint(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    console.log(`\nTesting: ${url}`);

    const ws = new WebSocket(url);
    const timeout = setTimeout(() => {
      console.log('  Timeout after 10 seconds');
      ws.close();
      resolve(false);
    }, 10000);

    ws.on('open', () => {
      console.log('  Connected!');
      clearTimeout(timeout);

      // Subscribe based on endpoint type
      if (url.includes('ws-subscriptions-clob')) {
        // CLOB format
        const msg = JSON.stringify({ assets_ids: [TEST_ASSET_ID], type: 'market' });
        console.log('  Sending CLOB subscribe:', msg.substring(0, 80) + '...');
        ws.send(msg);
      } else {
        // RTDS format
        const msg = JSON.stringify({
          action: 'subscribe',
          subscriptions: [{ topic: 'clob_market', type: 'agg_orderbook', filters: JSON.stringify([TEST_ASSET_ID]) }]
        });
        console.log('  Sending RTDS subscribe:', msg.substring(0, 80) + '...');
        ws.send(msg);
      }
    });

    let gotMessage = false;
    ws.on('message', (data) => {
      const message = data.toString();
      gotMessage = true;

      if (message.length < 100) {
        console.log('  Message:', message);
      } else {
        try {
          const parsed = JSON.parse(message);
          console.log('  Message type:', parsed.event_type || parsed.topic || 'unknown');
          if (parsed.event_type === 'book' || parsed.type === 'agg_orderbook') {
            console.log('  Got orderbook! bids:', parsed.bids?.length || 0, 'asks:', parsed.asks?.length || 0);
          }
        } catch {
          console.log('  Message (truncated):', message.substring(0, 100) + '...');
        }
      }

      // Wait a bit for more messages then close
      setTimeout(() => {
        console.log('  Closing connection...');
        ws.close();
        resolve(true);
      }, 3000);
    });

    ws.on('error', (error) => {
      console.log('  Error:', (error as Error).message);
      clearTimeout(timeout);
      resolve(false);
    });

    ws.on('close', () => {
      clearTimeout(timeout);
      if (!gotMessage) {
        console.log('  Closed without receiving messages');
        resolve(false);
      }
    });
  });
}

async function main() {
  console.log('Testing Polymarket WebSocket endpoints...\n');

  for (const url of CLOB_WS_URLS) {
    const success = await testEndpoint(url);
    if (success) {
      console.log(`\n✅ Working endpoint: ${url}`);
    } else {
      console.log(`\n❌ Failed: ${url}`);
    }
  }

  console.log('\nTest complete');
}

main().catch(console.error);
