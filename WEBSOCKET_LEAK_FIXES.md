# WebSocket Connection Leak Fixes

## Overview
This document describes the comprehensive fixes applied to `/Users/shawn/poly-sdk/src/services/realtime-service-v2.ts` to resolve WebSocket connection leak issues identified in the analysis report.

## Issues Fixed

### 1. RTDS Client Cleanup Issues

#### Problem
- Multiple calls to `connect()` could create duplicate RTDS client instances
- No verification that old connections were closed before creating new ones

#### Solution
```typescript
// Before
connect(): this {
  if (!this.client) {
    this.client = new RealTimeDataClient({...});
    this.client.connect();
  }
  this.connectClobWs();
  return this;
}

// After
connect(): this {
  if (!this.client) {
    this.client = new RealTimeDataClient({...});
    this.client.connect();
  } else if (!this.connected) {
    // Client exists but not connected - reconnect it
    this.client.connect();
  }
  this.connectClobWs();
  return this;
}
```

### 2. CLOB WebSocket Connection State Management

#### Problem
- No mechanism to prevent duplicate connection attempts
- Stale connections in CONNECTING or CLOSING states could accumulate
- No distinction between graceful and forced disconnection

#### Solution
Added connection state tracking:
```typescript
private clobConnecting = false;      // Prevent duplicate attempts
private clobDisconnecting = false;   // Track graceful disconnection
private clobConnectionCount = 0;     // Monitor total connections
```

Enhanced `connectClobWs()` with:
- Check for in-progress connections (skip if already connecting)
- Cleanup of stale CONNECTING connections
- Wait for CLOSING connections to complete before retrying
- Connection counting for debugging

### 3. Reconnection Backoff Upper Limit

#### Problem
- Fast reconnection (100ms base) without upper limit could cause connection storms
- `RECONNECT_MAX_DELAY = 1000` (1 second) was too aggressive

#### Solution
```typescript
// Before
private readonly RECONNECT_MAX_DELAY = 1000; // 1 second max

// After
private readonly RECONNECT_MAX_DELAY = 5000; // 5 seconds max (prevents connection storms)
```

### 4. Event Handler Cleanup During Forced Reconnect

#### Problem
- `forceReconnectClob()` set `onclose = null` but didn't remove other handlers
- Event handlers could still fire during async operations

#### Solution
```typescript
private forceReconnectClob(): void {
  this.stopClobPing();
  this.stopClobWatchdog();

  if (this.clobWs) {
    const ws = this.clobWs;
    this.clobWs = null; // Clear reference first

    // Remove ALL event handlers
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;

    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }

  this.clobConnected = false;
  this.clobConnecting = false;
  this.scheduleReconnect();
}
```

### 5. Centralized Connection Cleanup

#### Problem
- Connection cleanup code duplicated across multiple methods
- No single source of truth for proper cleanup

#### Solution
Added `cleanupClobConnection()` method:
```typescript
private cleanupClobConnection(): void {
  if (!this.clobWs) return;

  const ws = this.clobWs;
  this.clobWs = null;

  try {
    // Remove all event handlers
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;

    // Close if not already closed
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.close();
    }
  } catch (error) {
    this.log(`[CLOB] Error during connection cleanup: ${error}`);
  }
}
```

### 6. Graceful vs Forced Disconnection

#### Problem
- No way to distinguish between user-initiated disconnect and error reconnection
- `disconnect()` would trigger reconnection if `autoReconnect` was enabled

#### Solution
```typescript
// Set flag to prevent reconnection during graceful disconnect
private disconnectClobWs(): void {
  this.clobDisconnecting = true;
  // ... cleanup code ...
}

// Check flag in onclose handler
this.clobWs.onclose = (event) => {
  // ...
  if (this.config.autoReconnect && !this.clobDisconnecting) {
    this.scheduleReconnect();
  } else if (this.clobDisconnecting) {
    this.log('[CLOB] Graceful disconnect, not reconnecting');
    this.clobDisconnecting = false;
  }
};
```

### 7. Async Unsubscribe Safety

#### Problem
- `unsubscribe()` calls could throw errors during async operations
- No error handling around `sendUnsubscription()` calls
- Event handlers not removed before sending network unsubscribe

#### Solution
Applied to all subscription types:
```typescript
unsubscribe: () => {
  // 1. Remove event handlers FIRST (synchronous)
  this.off('eventName', handler);

  // 2. Send unsubscribe (async, may fail - use try/catch)
  try {
    this.sendUnsubscription({ subscriptions });
  } catch (error) {
    this.log(`[Type] Error sending unsubscribe: ${error}`);
  }

  // 3. Clean up tracking maps LAST
  this.subscriptions.delete(subId);
  this.subscriptionMessages.delete(subId);
}
```

### 8. Bulk Unsubscribe Resilience

#### Problem
- `unsubscribeAll()` would stop if any individual unsubscribe failed
- Could leave orphaned subscriptions

#### Solution
```typescript
unsubscribeAll(): void {
  const subscriptionsToRemove = Array.from(this.subscriptions.values());

  // Process all, catching errors for each
  for (const sub of subscriptionsToRemove) {
    try {
      sub.unsubscribe();
    } catch (error) {
      this.log(`[Service] Error unsubscribing ${sub.id}: ${error}`);
    }
  }

  this.subscriptions.clear();
  this.subscriptionMessages.clear();
}
```

### 9. Enhanced Connection Monitoring

#### Problem
- Limited visibility into connection state for debugging
- No way to detect connection leaks

#### Solution
Enhanced `getConnectionStatus()`:
```typescript
getConnectionStatus(): {
  rtds: boolean;
  clob: boolean;
  overall: boolean;
  lastClobData: number;
  lastClobPong: number;
  reconnectAttempts: number;
  missedPongs: number;
  connectionCount: number;        // NEW: Track total connections created
  clobConnecting: boolean;        // NEW: Connection in progress
  clobDisconnecting: boolean;     // NEW: Graceful disconnect in progress
}
```

## Testing Recommendations

### 1. Connection Lifecycle Test
```typescript
const service = new RealtimeServiceV2({ debug: true });

// Connect
service.connect();
await sleep(1000);

// Check status
const status1 = service.getConnectionStatus();
console.log('After connect:', status1);

// Disconnect
service.disconnect();
await sleep(1000);

const status2 = service.getConnectionStatus();
console.log('After disconnect:', status2);

// Verify no lingering connections
assert(status2.clob === false);
assert(status2.clobConnecting === false);
```

### 2. Rapid Reconnection Test
```typescript
const service = new RealtimeServiceV2({ debug: true, autoReconnect: true });

// Connect and force multiple reconnections
service.connect();

for (let i = 0; i < 10; i++) {
  service.forceReconnectClob(); // Private - access via wrapper
  await sleep(100);
}

// Check connection count - should be ~11 (initial + 10 reconnects)
const status = service.getConnectionStatus();
console.log('Connection count:', status.connectionCount);

// Clean up
service.disconnect();
```

### 3. Subscription Cleanup Test
```typescript
const service = new RealtimeServiceV2({ debug: true });
service.connect();

// Create multiple subscriptions
const subs = [];
for (let i = 0; i < 10; i++) {
  subs.push(service.subscribeMarkets([`token${i}`], {}));
}

// Verify subscriptions created
assert(service.getActiveSubscriptions().length === 10);

// Unsubscribe all
service.unsubscribeAll();

// Verify cleanup
assert(service.getActiveSubscriptions().length === 0);

service.disconnect();
```

### 4. Connection Leak Detection
Monitor connection count over time during normal operation:
```typescript
const service = new RealtimeServiceV2({ debug: true, autoReconnect: true });
service.connect();

setInterval(() => {
  const status = service.getConnectionStatus();
  console.log(`Connections: ${status.connectionCount}, Active: ${status.clob}`);

  // Alert if connection count grows unexpectedly
  if (status.connectionCount > 100) {
    console.error('Possible connection leak detected!');
  }
}, 5000);
```

## Summary

The fixes address all identified issues:

1. ✅ RTDS client reuse - prevents duplicate client creation
2. ✅ Connection state validation - prevents duplicate CLOB connections
3. ✅ Reconnection backoff upper limit - prevents connection storms (5s max)
4. ✅ Complete event handler cleanup - removes all handlers before close
5. ✅ Graceful disconnect handling - prevents unwanted reconnection
6. ✅ Async-safe unsubscribe - handles errors, removes handlers first
7. ✅ Centralized cleanup - single source of truth for connection cleanup
8. ✅ Connection monitoring - track total connections and state
9. ✅ Resilient bulk unsubscribe - continues on individual failures

## Performance Impact

- Minimal overhead from state tracking (3 boolean flags, 1 counter)
- Improved stability from preventing connection leaks
- Better debugging through enhanced status reporting
- Reduced network load from preventing connection storms (5s max backoff vs 1s)

## Migration Notes

No API changes - all fixes are internal implementation improvements. Existing code using `RealtimeServiceV2` will continue to work without modifications while benefiting from the leak prevention.
