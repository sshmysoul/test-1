/**
 * RealtimeService V2
 *
 * Comprehensive real-time data service using:
 * - CLOB WebSocket (wss://ws-subscriptions-clob.polymarket.com) for market data (stable, official)
 * - RTDS WebSocket (wss://ws-live-data.polymarket.com) for crypto prices, comments, etc.
 *
 * Supports ALL available topics:
 * - clob_market: price_change, book, last_trade_price, tick_size_change (via CLOB WebSocket)
 * - clob_user: order, trade (requires authentication, via CLOB WebSocket)
 * - crypto_prices: update (BTC, ETH, etc.) (via RTDS)
 * - equity_prices: update (AAPL, etc.) (via RTDS)
 * - comments: comment_created, comment_removed, reaction_created, reaction_removed (via RTDS)
 * - rfq: request_*, quote_* (via RTDS)
 */

import { EventEmitter } from 'events';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { WebSocket } from 'ws';
import {
  RealTimeDataClient,
  type Message,
  type ClobApiKeyCreds,
  ConnectionStatus,
} from '@polymarket/real-time-data-client';
import type { PriceUpdate, BookUpdate, Orderbook, OrderbookLevel } from '../core/types.js';

// CLOB WebSocket endpoint (official, stable for market data)
const CLOB_WS_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';

// ============================================================================
// Types
// ============================================================================

export interface RealtimeServiceConfig {
  /** Auto-reconnect on disconnect (default: true) */
  autoReconnect?: boolean;
  /** Ping interval in ms (default: 5000) */
  pingInterval?: number;
  /** Enable debug logging (default: false) */
  debug?: boolean;
}

// Market data types
/**
 * Extended orderbook snapshot from WebSocket with additional trading parameters.
 * Extends the base Orderbook type from core/types.ts.
 */
export interface OrderbookSnapshot extends Orderbook {
  /** Token ID (ERC-1155 token identifier, required in WebSocket context) */
  tokenId: string;
  /** @deprecated Use tokenId instead */
  assetId: string;
  /** Market condition ID (required in WebSocket context) */
  market: string;
  /** Tick size for price rounding */
  tickSize: string;
  /** Minimum order size */
  minOrderSize: string;
  /** Hash for change detection (required in WebSocket context) */
  hash: string;
}

export interface LastTradeInfo {
  assetId: string;
  price: number;
  side: 'BUY' | 'SELL';
  size: number;
  timestamp: number;
}

export interface PriceChange {
  assetId: string;
  changes: Array<{ price: string; size: string }>;
  timestamp: number;
}

export interface TickSizeChange {
  assetId: string;
  oldTickSize: string;
  newTickSize: string;
  timestamp: number;
}

export interface MarketEvent {
  conditionId: string;
  type: 'created' | 'resolved';
  data: Record<string, unknown>;
  timestamp: number;
}

// User data types (requires authentication)
export interface UserOrder {
  orderId: string;
  market: string;
  asset: string;
  side: 'BUY' | 'SELL';
  price: number;
  originalSize: number;
  matchedSize: number;
  eventType: 'PLACEMENT' | 'UPDATE' | 'CANCELLATION';
  timestamp: number;
}

export interface UserTrade {
  tradeId: string;
  market: string;
  outcome: string;
  price: number;
  size: number;
  side: 'BUY' | 'SELL';
  status: 'MATCHED' | 'MINED' | 'CONFIRMED' | 'RETRYING' | 'FAILED';
  timestamp: number;
  transactionHash?: string;
}

// Activity types
/**
 * Activity trade from WebSocket
 *
 * 实测验证 (2025-12-28)：proxyWallet 和 name 是顶层字段，不在 trader 对象里
 */
export interface ActivityTrade {
  /** Token ID (用于下单) */
  asset: string;
  /** Market condition ID */
  conditionId: string;
  /** Event slug */
  eventSlug: string;
  /** Market slug (可用于过滤) */
  marketSlug: string;
  /** Outcome (Yes/No) */
  outcome: string;
  /** Trade price */
  price: number;
  /** Trade side */
  side: 'BUY' | 'SELL';
  /** Trade size in shares */
  size: number;
  /** Timestamp (Unix seconds) */
  timestamp: number;
  /** Transaction hash */
  transactionHash: string;

  // ========== 交易者信息 ==========

  /**
   * Trader info object - 用于 Copy Trading 过滤目标钱包
   *
   * 注意: 实测验证 (2025-12-28) 数据结构为:
   * {
   *   trader: { name: "username", address: "0x..." }
   * }
   * 而非顶层 proxyWallet
   */
  trader?: {
    /** 交易者用户名 */
    name?: string;
    /** 交易者钱包地址 - Copy Trading 过滤关键字段！ */
    address?: string;
  };
}

// External price types
export interface CryptoPrice {
  symbol: string;
  price: number;
  timestamp: number;
}

export interface EquityPrice {
  symbol: string;
  price: number;
  timestamp: number;
}

// Comment types
export interface Comment {
  id: string;
  parentEntityId: number;
  parentEntityType: 'Event' | 'Series';
  content?: string;
  author?: string;
  timestamp: number;
}

export interface Reaction {
  id: string;
  commentId: string;
  type: string;
  author?: string;
  timestamp: number;
}

// RFQ types
export interface RFQRequest {
  id: string;
  market: string;
  side: 'BUY' | 'SELL';
  size: number;
  status: 'created' | 'edited' | 'canceled' | 'expired';
  timestamp: number;
}

export interface RFQQuote {
  id: string;
  requestId: string;
  price: number;
  size: number;
  status: 'created' | 'edited' | 'canceled' | 'expired';
  timestamp: number;
}

// Subscription types
export interface Subscription {
  id: string;
  topic: string;
  type: string;
  unsubscribe: () => void;
}

export interface MarketSubscription extends Subscription {
  tokenIds: string[];
}

// Event handler types
export interface MarketDataHandlers {
  onOrderbook?: (book: OrderbookSnapshot) => void;
  onPriceChange?: (change: PriceChange) => void;
  onLastTrade?: (trade: LastTradeInfo) => void;
  onTickSizeChange?: (change: TickSizeChange) => void;
  onMarketEvent?: (event: MarketEvent) => void;
  onError?: (error: Error) => void;
}

export interface UserDataHandlers {
  onOrder?: (order: UserOrder) => void;
  onTrade?: (trade: UserTrade) => void;
  onError?: (error: Error) => void;
}

export interface ActivityHandlers {
  onTrade?: (trade: ActivityTrade) => void;
  onError?: (error: Error) => void;
}

export interface CryptoPriceHandlers {
  onPrice?: (price: CryptoPrice) => void;
  onError?: (error: Error) => void;
}

export interface EquityPriceHandlers {
  onPrice?: (price: EquityPrice) => void;
  onError?: (error: Error) => void;
}

// ============================================================================
// RealtimeServiceV2 Implementation
// ============================================================================

export class RealtimeServiceV2 extends EventEmitter {
  // RTDS client (for crypto_prices, comments, etc.)
  private client: RealTimeDataClient | null = null;

  // CLOB WebSocket client (for market data - more stable)
  private clobWs: WebSocket | null = null;
  private clobPingInterval: ReturnType<typeof setInterval> | null = null;
  private clobReconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private clobWatchdogInterval: ReturnType<typeof setInterval> | null = null;
  private clobConnected = false;
  private clobSubscribedAssets: Set<string> = new Set();
  private lastClobMessageTime = 0; // For watchdog - includes PONG
  private lastClobDataTime = 0; // For watchdog - actual data only (not PONG)

  // Connection state management to prevent leaks
  private clobConnecting = false; // Prevent duplicate connection attempts
  private clobDisconnecting = false; // Track graceful disconnection
  private clobConnectionCount = 0; // Track total connections created (for debugging)

  // PONG response tracking - aggressive for HFT
  private lastPongTime = 0;
  private pendingPing = false;
  private missedPongs = 0;
  private readonly MAX_MISSED_PONGS = 1; // 1 missed PONG = immediate reconnect

  // Fast reconnection for HFT - minimal backoff with upper limit
  private readonly RECONNECT_BASE_DELAY = 100; // 100ms base
  private readonly RECONNECT_MAX_DELAY = 5000; // 5 seconds max (increased from 1s to prevent connection storms)
  private readonly RECONNECT_MAX_ATTEMPTS = 50; // More attempts with fast retry
  private reconnectAttempts = 0;

  private config: RealtimeServiceConfig;
  private subscriptions: Map<string, Subscription> = new Map();
  private subscriptionIdCounter = 0;
  private connected = false;

  // Store subscription messages for reconnection (RTDS only)
  private subscriptionMessages: Map<string, { subscriptions: Array<{ topic: string; type: string; filters?: string; clob_auth?: ClobApiKeyCreds }> }> = new Map();

  // Caches
  private priceCache: Map<string, PriceUpdate> = new Map();
  private bookCache: Map<string, OrderbookSnapshot> = new Map();
  private lastTradeCache: Map<string, LastTradeInfo> = new Map();

  constructor(config: RealtimeServiceConfig = {}) {
    super();
    this.config = {
      autoReconnect: config.autoReconnect ?? true,
      pingInterval: config.pingInterval ?? 2000, // 2 seconds for HFT (faster disconnect detection)
      debug: config.debug ?? false,
    };
  }

  // ============================================================================
  // Connection Management
  // ============================================================================

  /**
   * Connect to WebSocket servers (both CLOB and RTDS)
   */
  connect(): this {
    // Connect to RTDS (for crypto_prices, comments, etc.)
    // Ensure we don't create duplicate RTDS clients
    if (!this.client) {
      this.client = new RealTimeDataClient({
        onConnect: this.handleConnect.bind(this),
        onMessage: this.handleMessage.bind(this),
        onStatusChange: this.handleStatusChange.bind(this),
        autoReconnect: this.config.autoReconnect,
        pingInterval: 5000, // RTDS uses 5 second ping
      });
      this.client.connect();
    } else if (!this.connected) {
      // Client exists but not connected - reconnect it
      this.client.connect();
    }

    // Connect to CLOB WebSocket (for market data - more stable)
    this.connectClobWs();

    return this;
  }

  /**
   * Connect to CLOB WebSocket for market data
   * Implements connection leak prevention through state management
   */
  private connectClobWs(): void {
    // Prevent duplicate connection attempts
    if (this.clobConnecting) {
      this.log('[CLOB] Connection attempt already in progress, skipping');
      return;
    }

    // Check existing connection state
    if (this.clobWs) {
      if (this.clobWs.readyState === WebSocket.OPEN) {
        this.log('[CLOB] Already connected');
        return;
      }

      // Close any existing connection that's not OPEN or CLOSED
      if (this.clobWs.readyState === WebSocket.CONNECTING) {
        this.log('[CLOB] Closing stale CONNECTING connection');
        this.cleanupClobConnection();
      } else if (this.clobWs.readyState === WebSocket.CLOSING) {
        this.log('[CLOB] Waiting for existing connection to close');
        // Schedule retry after connection closes - use reconnect timeout to track it
        if (this.clobReconnectTimeout) {
          clearTimeout(this.clobReconnectTimeout);
        }
        this.clobReconnectTimeout = setTimeout(() => this.connectClobWs(), 100);
        return;
      }
    }

    this.clobConnecting = true;
    this.clobDisconnecting = false;
    this.clobConnectionCount++;
    this.log(`[CLOB] Connecting... (connection #${this.clobConnectionCount})`);

    try {
      this.clobWs = new WebSocket(CLOB_WS_URL);

      this.clobWs.onopen = () => {
        this.clobConnecting = false;
        this.log('[CLOB] Connected');
        this.clobConnected = true;
        this.lastClobMessageTime = Date.now();
        this.lastClobDataTime = Date.now();

        // Reset reconnection state on successful connection
        this.reconnectAttempts = 0;
        this.missedPongs = 0;
        this.pendingPing = false;

        this.emit('clobConnected');

        // Start ping interval (every 10 seconds as per official docs)
        this.startClobPing();

        // Start watchdog (force reconnect if no data for 30 seconds)
        this.startClobWatchdog();

        // Re-subscribe to all assets on reconnect
        if (this.clobSubscribedAssets.size > 0) {
          const assetIds = Array.from(this.clobSubscribedAssets);
          this.log(`[CLOB] Subscribing to ${assetIds.length} assets`);
          this.sendClobSubscribe(assetIds);
        }
      };

      this.clobWs.onmessage = (event) => {
        this.handleClobMessage(event.data as string);
      };

      this.clobWs.onerror = (error) => {
        this.clobConnecting = false;
        this.log(`[CLOB] Error: ${error}`);
        this.emit('clobError', error);
        // Note: onerror is usually followed by onclose, so we don't reconnect here
        // to avoid duplicate reconnection attempts
      };

      this.clobWs.onclose = (event) => {
        this.clobConnecting = false;
        this.log(`[CLOB] Disconnected: code=${event.code}`);
        this.clobConnected = false;

        // Clean up resources
        this.stopClobPing();
        this.stopClobWatchdog();
        this.emit('clobDisconnected');

        // Auto-reconnect with exponential backoff (only if not gracefully disconnecting)
        if (this.config.autoReconnect && !this.clobDisconnecting) {
          this.scheduleReconnect();
        } else if (this.clobDisconnecting) {
          this.log('[CLOB] Graceful disconnect, not reconnecting');
          this.clobDisconnecting = false;
        }
      };
    } catch (error) {
      this.clobConnecting = false;
      this.log(`[CLOB] Failed to connect: ${error}`);
      if (this.config.autoReconnect && !this.clobDisconnecting) {
        this.scheduleReconnect();
      }
    }
  }

  /**
   * Start CLOB WebSocket ping interval with PONG response tracking
   */
  private startClobPing(): void {
    this.stopClobPing();
    this.pendingPing = false;
    this.missedPongs = 0;

    this.clobPingInterval = setInterval(() => {
      if (this.clobWs && this.clobWs.readyState === WebSocket.OPEN) {
        // Check if previous PING received a PONG
        if (this.pendingPing) {
          this.missedPongs++;
          this.log(`[CLOB] Missed PONG response (${this.missedPongs}/${this.MAX_MISSED_PONGS})`);
          if (this.missedPongs >= this.MAX_MISSED_PONGS) {
            this.log('[CLOB] Too many missed PONGs, forcing reconnect');
            this.forceReconnectClob();
            return;
          }
        }
        this.pendingPing = true;
        this.clobWs.send('PING');
      }
    }, this.config.pingInterval);
  }

  /**
   * Stop CLOB WebSocket ping interval
   */
  private stopClobPing(): void {
    if (this.clobPingInterval) {
      clearInterval(this.clobPingInterval);
      this.clobPingInterval = null;
    }
  }

  /**
   * Start watchdog - aggressive timeouts for HFT
   * Separates actual data time from heartbeat time
   */
  private startClobWatchdog(): void {
    this.stopClobWatchdog();
    this.clobWatchdogInterval = setInterval(() => {
      const now = Date.now();
      const timeSinceLastData = now - this.lastClobDataTime;
      const timeSinceLastMessage = now - this.lastClobMessageTime;

      // If we have subscriptions but no data for 5 seconds, reconnect (HFT aggressive)
      if (this.clobSubscribedAssets.size > 0 && this.lastClobDataTime > 0 && timeSinceLastData > 5000) {
        this.log(`[CLOB] Watchdog: No data for ${Math.round(timeSinceLastData / 1000)}s, forcing reconnect`);
        this.forceReconnectClob();
        return;
      }

      // If no messages at all (including PONG) for 10 seconds, connection is likely dead
      if (this.lastClobMessageTime > 0 && timeSinceLastMessage > 10000) {
        this.log(`[CLOB] Watchdog: No messages for ${Math.round(timeSinceLastMessage / 1000)}s, forcing reconnect`);
        this.forceReconnectClob();
      }
    }, 1000); // Check every 1 second for HFT
  }

  /**
   * Stop watchdog
   */
  private stopClobWatchdog(): void {
    if (this.clobWatchdogInterval) {
      clearInterval(this.clobWatchdogInterval);
      this.clobWatchdogInterval = null;
    }
  }

  /**
   * Calculate reconnect delay with exponential backoff and jitter
   */
  private getReconnectDelay(): number {
    const delay = Math.min(
      this.RECONNECT_BASE_DELAY * Math.pow(2, this.reconnectAttempts),
      this.RECONNECT_MAX_DELAY
    );
    // Add 10% random jitter to prevent thundering herd
    return Math.round(delay + Math.random() * delay * 0.1);
  }

  /**
   * Schedule a reconnection with exponential backoff
   */
  private scheduleReconnect(): void {
    // Clear any existing reconnect timeout
    if (this.clobReconnectTimeout) {
      clearTimeout(this.clobReconnectTimeout);
      this.clobReconnectTimeout = null;
    }

    if (this.reconnectAttempts >= this.RECONNECT_MAX_ATTEMPTS) {
      this.log(`[CLOB] Max reconnect attempts (${this.RECONNECT_MAX_ATTEMPTS}) reached, giving up`);
      this.emit('clobMaxReconnectReached');
      return;
    }

    const delay = this.getReconnectDelay();
    this.reconnectAttempts++;
    this.log(`[CLOB] Scheduling reconnect in ${delay}ms (attempt ${this.reconnectAttempts}/${this.RECONNECT_MAX_ATTEMPTS})`);

    this.clobReconnectTimeout = setTimeout(() => {
      this.connectClobWs();
    }, delay);
  }

  /**
   * Force reconnect CLOB WebSocket
   * Properly cleans up resources before reconnecting
   */
  private forceReconnectClob(): void {
    this.log('[CLOB] Force reconnecting...');

    // Stop all intervals first
    this.stopClobPing();
    this.stopClobWatchdog();

    // Clean up existing connection properly
    if (this.clobWs) {
      // Remove event handlers to prevent callbacks during cleanup
      const ws = this.clobWs;
      this.clobWs = null;

      // Clean up asynchronously to avoid blocking
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;

        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch (error) {
        this.log(`[CLOB] Error during cleanup: ${error}`);
      }
    }

    this.clobConnected = false;
    this.clobConnecting = false;

    // Use exponential backoff for reconnection
    this.scheduleReconnect();
  }

  /**
   * Send subscribe message to CLOB WebSocket
   */
  private sendClobSubscribe(assetIds: string[]): void {
    if (this.clobWs && this.clobWs.readyState === WebSocket.OPEN) {
      const msg = JSON.stringify({
        assets_ids: assetIds,
        type: 'market',
      });
      this.log(`[CLOB] Subscribing to ${assetIds.length} assets`);
      this.clobWs.send(msg);
    }
  }

  /**
   * Send unsubscribe message to CLOB WebSocket
   */
  private sendClobUnsubscribe(assetIds: string[]): void {
    if (this.clobWs && this.clobWs.readyState === WebSocket.OPEN) {
      const msg = JSON.stringify({
        assets_ids: assetIds,
        operation: 'unsubscribe',
      });
      this.clobWs.send(msg);
    }
  }

  /**
   * Handle CLOB WebSocket messages
   */
  private handleClobMessage(data: string): void {
    // Update last message time for watchdog (includes PONG)
    this.lastClobMessageTime = Date.now();

    // Handle PONG response - track for health monitoring
    if (data === 'PONG' || data === 'pong') {
      this.pendingPing = false;
      this.missedPongs = 0;
      this.lastPongTime = Date.now();
      return;
    }

    // Update last data time (actual data, not heartbeat)
    this.lastClobDataTime = Date.now();

    try {
      const message = JSON.parse(data);
      const eventType = message.event_type;

      switch (eventType) {
        case 'book': {
          const book = this.parseClobOrderbook(message);
          this.bookCache.set(book.assetId, book);
          this.emit('orderbook', book);

          // Also emit derived price
          const priceUpdate = this.calculateDerivedPrice(book.assetId, book);
          if (priceUpdate) {
            this.priceCache.set(book.assetId, priceUpdate);
            this.emit('price', priceUpdate);
          }
          break;
        }

        case 'price_change': {
          const change = this.parseClobPriceChange(message);
          this.emit('priceChange', change);

          // Update orderbook cache with new best bid/ask if available
          if (message.price_changes && Array.isArray(message.price_changes)) {
            for (const pc of message.price_changes) {
              const assetId = pc.asset_id;
              if (assetId && (pc.best_bid || pc.best_ask)) {
                const existingBook = this.bookCache.get(assetId);
                if (existingBook) {
                  // Update with new best bid/ask
                  if (pc.best_bid) {
                    const bestBid = parseFloat(pc.best_bid);
                    if (!isNaN(bestBid) && (existingBook.bids.length === 0 || existingBook.bids[0].price !== bestBid)) {
                      existingBook.bids = [{ price: bestBid, size: 0 }, ...existingBook.bids.slice(1)];
                    }
                  }
                  if (pc.best_ask) {
                    const bestAsk = parseFloat(pc.best_ask);
                    if (!isNaN(bestAsk) && (existingBook.asks.length === 0 || existingBook.asks[0].price !== bestAsk)) {
                      existingBook.asks = [{ price: bestAsk, size: 0 }, ...existingBook.asks.slice(1)];
                    }
                  }
                  existingBook.timestamp = Date.now();
                  this.emit('orderbook', existingBook);

                  // Emit derived price
                  const priceUpdate = this.calculateDerivedPrice(assetId, existingBook);
                  if (priceUpdate) {
                    this.priceCache.set(assetId, priceUpdate);
                    this.emit('price', priceUpdate);
                  }
                }
              }
            }
          }
          break;
        }

        case 'last_trade_price': {
          const trade = this.parseClobLastTrade(message);
          this.lastTradeCache.set(trade.assetId, trade);
          this.emit('lastTrade', trade);
          break;
        }

        case 'tick_size_change': {
          const change = this.parseClobTickSizeChange(message);
          this.emit('tickSizeChange', change);
          break;
        }

        default:
          this.log(`[CLOB] Unknown event type: ${eventType}`);
      }
    } catch (error) {
      this.log(`[CLOB] Failed to parse message: ${error}`);
    }
  }

  /**
   * Parse CLOB orderbook message
   */
  private parseClobOrderbook(message: Record<string, unknown>): OrderbookSnapshot {
    const bidsRaw = message.bids as Array<{ price: string; size: string }> || [];
    const asksRaw = message.asks as Array<{ price: string; size: string }> || [];

    const bids = bidsRaw
      .map(l => ({ price: parseFloat(l.price), size: parseFloat(l.size) }))
      .sort((a, b) => b.price - a.price);

    const asks = asksRaw
      .map(l => ({ price: parseFloat(l.price), size: parseFloat(l.size) }))
      .sort((a, b) => a.price - b.price);

    const tokenId = message.asset_id as string || '';
    return {
      tokenId,
      assetId: tokenId,
      market: message.market as string || '',
      bids,
      asks,
      timestamp: this.normalizeTimestamp(message.timestamp),
      tickSize: '0.01',
      minOrderSize: '1',
      hash: message.hash as string || '',
    };
  }

  /**
   * Parse CLOB price change message
   */
  private parseClobPriceChange(message: Record<string, unknown>): PriceChange {
    const priceChanges = message.price_changes as Array<Record<string, unknown>> || [];

    // Return first price change or empty
    if (priceChanges.length > 0) {
      const pc = priceChanges[0];
      return {
        assetId: pc.asset_id as string || '',
        changes: [{ price: pc.price as string || '0', size: pc.size as string || '0' }],
        timestamp: this.normalizeTimestamp(message.timestamp),
      };
    }

    return {
      assetId: '',
      changes: [],
      timestamp: Date.now(),
    };
  }

  /**
   * Parse CLOB last trade message
   */
  private parseClobLastTrade(message: Record<string, unknown>): LastTradeInfo {
    return {
      assetId: message.asset_id as string || '',
      price: parseFloat(message.price as string) || 0,
      side: message.side as 'BUY' | 'SELL' || 'BUY',
      size: parseFloat(message.size as string) || 0,
      timestamp: this.normalizeTimestamp(message.timestamp),
    };
  }

  /**
   * Parse CLOB tick size change message
   */
  private parseClobTickSizeChange(message: Record<string, unknown>): TickSizeChange {
    return {
      assetId: message.asset_id as string || '',
      oldTickSize: message.old_tick_size as string || '',
      newTickSize: message.new_tick_size as string || '',
      timestamp: this.normalizeTimestamp(message.timestamp),
    };
  }

  /**
   * Disconnect from WebSocket servers
   * Ensures complete cleanup of all resources
   */
  disconnect(): void {
    this.log('[Service] Disconnecting all connections...');

    // Disconnect RTDS - ensure complete cleanup
    if (this.client) {
      try {
        this.client.disconnect();
      } catch (error) {
        this.log(`[RTDS] Error during disconnect: ${error}`);
      }
      this.client = null;
      this.connected = false;
      this.subscriptionMessages.clear();
    }

    // Disconnect CLOB WebSocket
    this.disconnectClobWs();

    // Clear all subscriptions
    this.subscriptions.clear();
  }

  /**
   * Disconnect CLOB WebSocket with complete cleanup
   */
  private disconnectClobWs(): void {
    this.log('[CLOB] Disconnecting...');

    // Set flag to prevent reconnection
    this.clobDisconnecting = true;

    // Clear reconnect timeout
    if (this.clobReconnectTimeout) {
      clearTimeout(this.clobReconnectTimeout);
      this.clobReconnectTimeout = null;
    }

    // Stop intervals
    this.stopClobPing();
    this.stopClobWatchdog();

    // Clean up connection
    this.cleanupClobConnection();

    // Reset state
    this.clobConnected = false;
    this.clobConnecting = false;
    this.reconnectAttempts = 0;

    this.log('[CLOB] Disconnected');
  }

  /**
   * Clean up CLOB WebSocket connection and event handlers
   * Centralized cleanup to prevent leaks
   */
  private cleanupClobConnection(): void {
    if (!this.clobWs) {
      return;
    }

    const ws = this.clobWs;
    this.clobWs = null;

    try {
      // Remove all event handlers to prevent callbacks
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

  /**
   * Check if connected (both RTDS and CLOB)
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Check if CLOB WebSocket is connected
   */
  isClobConnected(): boolean {
    return this.clobConnected;
  }

  /**
   * Check if fully connected (both RTDS and CLOB)
   */
  isFullyConnected(): boolean {
    return this.connected && this.clobConnected;
  }

  /**
   * Get detailed connection status for debugging and monitoring
   */
  getConnectionStatus(): {
    rtds: boolean;
    clob: boolean;
    overall: boolean;
    lastClobData: number;
    lastClobPong: number;
    reconnectAttempts: number;
    missedPongs: number;
    connectionCount: number;
    clobConnecting: boolean;
    clobDisconnecting: boolean;
  } {
    return {
      rtds: this.connected,
      clob: this.clobConnected,
      overall: this.connected && this.clobConnected,
      lastClobData: this.lastClobDataTime,
      lastClobPong: this.lastPongTime,
      reconnectAttempts: this.reconnectAttempts,
      missedPongs: this.missedPongs,
      connectionCount: this.clobConnectionCount,
      clobConnecting: this.clobConnecting,
      clobDisconnecting: this.clobDisconnecting,
    };
  }

  /**
   * Reset reconnection attempts (useful after manual intervention)
   */
  resetReconnectAttempts(): void {
    this.reconnectAttempts = 0;
    this.log('[CLOB] Reconnect attempts reset');
  }

  // ============================================================================
  // Market Data Subscriptions (via CLOB WebSocket - stable, official)
  // ============================================================================

  /**
   * Subscribe to market data (orderbook, prices, trades) via RTDS
   * @param tokenIds - Array of token IDs to subscribe to
   * @param handlers - Event handlers
   */
  subscribeMarkets(tokenIds: string[], handlers: MarketDataHandlers = {}): MarketSubscription {
    const subId = `market_${++this.subscriptionIdCounter}`;
    const filterStr = JSON.stringify(tokenIds);

    // Subscribe via RTDS
    const subscriptions = [
      { topic: 'clob_market', type: 'agg_orderbook', filters: filterStr },
      { topic: 'clob_market', type: 'price_change', filters: filterStr },
      { topic: 'clob_market', type: 'last_trade_price', filters: filterStr },
    ];
    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);

    // Register handlers
    const orderbookHandler = (book: OrderbookSnapshot) => {
      if (tokenIds.includes(book.assetId)) {
        handlers.onOrderbook?.(book);
      }
    };

    const priceChangeHandler = (change: PriceChange) => {
      if (tokenIds.includes(change.assetId)) {
        handlers.onPriceChange?.(change);
      }
    };

    const lastTradeHandler = (trade: LastTradeInfo) => {
      if (tokenIds.includes(trade.assetId)) {
        handlers.onLastTrade?.(trade);
      }
    };

    const tickSizeHandler = (change: TickSizeChange) => {
      if (tokenIds.includes(change.assetId)) {
        handlers.onTickSizeChange?.(change);
      }
    };

    this.on('orderbook', orderbookHandler);
    this.on('priceChange', priceChangeHandler);
    this.on('lastTrade', lastTradeHandler);
    this.on('tickSizeChange', tickSizeHandler);

    const subscription: MarketSubscription = {
      id: subId,
      topic: 'clob_market',
      type: '*',
      tokenIds,
      unsubscribe: () => {
        // Remove event handlers first
        this.off('orderbook', orderbookHandler);
        this.off('priceChange', priceChangeHandler);
        this.off('lastTrade', lastTradeHandler);
        this.off('tickSizeChange', tickSizeHandler);

        // Send unsubscribe message (may be async, but don't wait)
        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[Market] Error sending unsubscribe: ${error}`);
        }

        // Clean up tracking maps
        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  /**
   * Subscribe to a single market (YES + NO tokens)
   * Also emits derived price updates compatible with old API
   */
  subscribeMarket(
    yesTokenId: string,
    noTokenId: string,
    handlers: MarketDataHandlers & {
      onPriceUpdate?: (update: PriceUpdate) => void;
      onBookUpdate?: (update: BookUpdate) => void;
      onPairUpdate?: (update: { yes: PriceUpdate; no: PriceUpdate; spread: number }) => void;
    } = {}
  ): MarketSubscription {
    let lastYesUpdate: PriceUpdate | undefined;
    let lastNoUpdate: PriceUpdate | undefined;

    const checkPairUpdate = () => {
      if (lastYesUpdate && lastNoUpdate && handlers.onPairUpdate) {
        handlers.onPairUpdate({
          yes: lastYesUpdate,
          no: lastNoUpdate,
          spread: lastYesUpdate.price + lastNoUpdate.price,
        });
      }
    };

    return this.subscribeMarkets([yesTokenId, noTokenId], {
      onOrderbook: (book) => {
        handlers.onOrderbook?.(book);

        // Convert to BookUpdate for backward compatibility
        if (handlers.onBookUpdate) {
          const bookUpdate: BookUpdate = {
            assetId: book.assetId,
            bids: book.bids,
            asks: book.asks,
            timestamp: book.timestamp,
          };
          handlers.onBookUpdate(bookUpdate);
        }

        // Calculate derived price (Polymarket display logic)
        const priceUpdate = this.calculateDerivedPrice(book.assetId, book);
        if (priceUpdate) {
          this.priceCache.set(book.assetId, priceUpdate);

          if (book.assetId === yesTokenId) {
            lastYesUpdate = priceUpdate;
          } else if (book.assetId === noTokenId) {
            lastNoUpdate = priceUpdate;
          }

          handlers.onPriceUpdate?.(priceUpdate);
          this.emit('priceUpdate', priceUpdate);
          checkPairUpdate();
        }
      },
      onLastTrade: (trade) => {
        handlers.onLastTrade?.(trade);
        this.lastTradeCache.set(trade.assetId, trade);

        // Recalculate derived price with new last trade
        const book = this.bookCache.get(trade.assetId);
        if (book) {
          const priceUpdate = this.calculateDerivedPrice(trade.assetId, book);
          if (priceUpdate) {
            this.priceCache.set(trade.assetId, priceUpdate);

            if (trade.assetId === yesTokenId) {
              lastYesUpdate = priceUpdate;
            } else if (trade.assetId === noTokenId) {
              lastNoUpdate = priceUpdate;
            }

            handlers.onPriceUpdate?.(priceUpdate);
            this.emit('priceUpdate', priceUpdate);
            checkPairUpdate();
          }
        }
      },
      onPriceChange: handlers.onPriceChange,
      onTickSizeChange: handlers.onTickSizeChange,
      onError: handlers.onError,
    });
  }

  /**
   * Subscribe to market lifecycle events (creation, resolution)
   */
  subscribeMarketEvents(handlers: { onMarketEvent?: (event: MarketEvent) => void }): Subscription {
    const subId = `market_event_${++this.subscriptionIdCounter}`;

    const subscriptions = [
      { topic: 'clob_market', type: 'market_created' },
      { topic: 'clob_market', type: 'market_resolved' },
    ];

    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);

    const handler = (event: MarketEvent) => handlers.onMarketEvent?.(event);
    this.on('marketEvent', handler);

    const subscription: Subscription = {
      id: subId,
      topic: 'clob_market',
      type: 'lifecycle',
      unsubscribe: () => {
        this.off('marketEvent', handler);

        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[MarketEvent] Error sending unsubscribe: ${error}`);
        }

        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  // ============================================================================
  // User Data Subscriptions (clob_user) - Requires Authentication
  // ============================================================================

  /**
   * Subscribe to user order and trade events
   * @param credentials - CLOB API credentials
   * @param handlers - Event handlers
   */
  subscribeUserEvents(credentials: ClobApiKeyCreds, handlers: UserDataHandlers = {}): Subscription {
    const subId = `user_${++this.subscriptionIdCounter}`;

    const subscriptions = [
      { topic: 'clob_user', type: '*', clob_auth: credentials },
    ];

    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);

    const orderHandler = (order: UserOrder) => handlers.onOrder?.(order);
    const tradeHandler = (trade: UserTrade) => handlers.onTrade?.(trade);

    this.on('userOrder', orderHandler);
    this.on('userTrade', tradeHandler);

    const subscription: Subscription = {
      id: subId,
      topic: 'clob_user',
      type: '*',
      unsubscribe: () => {
        this.off('userOrder', orderHandler);
        this.off('userTrade', tradeHandler);

        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[UserEvent] Error sending unsubscribe: ${error}`);
        }

        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  // ============================================================================
  // Activity Subscriptions (trades, orders_matched)
  // ============================================================================

  /**
   * Subscribe to trading activity for a market or event
   * @param filter - Event or market slug (optional - if empty, subscribes to all activity)
   * @param handlers - Event handlers
   */
  subscribeActivity(
    filter: { eventSlug?: string; marketSlug?: string } = {},
    handlers: ActivityHandlers = {}
  ): Subscription {
    const subId = `activity_${++this.subscriptionIdCounter}`;

    // Build filter object with snake_case keys (as expected by the server)
    // Only include filters if we have actual filter values
    const hasFilter = filter.eventSlug || filter.marketSlug;
    const filterObj: Record<string, string> = {};
    if (filter.eventSlug) filterObj.event_slug = filter.eventSlug;
    if (filter.marketSlug) filterObj.market_slug = filter.marketSlug;

    // Create subscription objects - only include filters field if we have filters
    const subscriptions = hasFilter
      ? [
          { topic: 'activity', type: 'trades', filters: JSON.stringify(filterObj) },
          { topic: 'activity', type: 'orders_matched', filters: JSON.stringify(filterObj) },
        ]
      : [
          { topic: 'activity', type: 'trades' },
          { topic: 'activity', type: 'orders_matched' },
        ];

    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);

    const handler = (trade: ActivityTrade) => handlers.onTrade?.(trade);
    this.on('activityTrade', handler);

    const subscription: Subscription = {
      id: subId,
      topic: 'activity',
      type: '*',
      unsubscribe: () => {
        this.off('activityTrade', handler);

        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[Activity] Error sending unsubscribe: ${error}`);
        }

        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  /**
   * Subscribe to ALL trading activity across all markets (no filtering)
   * This is useful for Copy Trading - monitoring Smart Money across the platform
   * @param handlers - Event handlers
   */
  subscribeAllActivity(handlers: ActivityHandlers = {}): Subscription {
    return this.subscribeActivity({}, handlers);
  }

  // ============================================================================
  // Crypto Price Subscriptions
  // ============================================================================

  /**
   * Subscribe to crypto price updates
   * @param symbols - Array of symbols (e.g., ['BTCUSDT', 'ETHUSDT'])
   * @param handlers - Event handlers
   */
  subscribeCryptoPrices(symbols: string[], handlers: CryptoPriceHandlers = {}): Subscription {
    const subId = `crypto_${++this.subscriptionIdCounter}`;

    // Subscribe to each symbol
    const subscriptions = symbols.map(symbol => ({
      topic: 'crypto_prices',
      type: 'update',
      filters: JSON.stringify({ symbol }),
    }));

    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);

    const handler = (price: CryptoPrice) => {
      if (symbols.includes(price.symbol)) {
        handlers.onPrice?.(price);
      }
    };
    this.on('cryptoPrice', handler);

    const subscription: Subscription = {
      id: subId,
      topic: 'crypto_prices',
      type: 'update',
      unsubscribe: () => {
        this.off('cryptoPrice', handler);

        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[CryptoPrice] Error sending unsubscribe: ${error}`);
        }

        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  /**
   * Subscribe to Chainlink crypto prices
   * @param symbols - Array of symbols (e.g., ['ETH/USD', 'BTC/USD'])
   */
  subscribeCryptoChainlinkPrices(symbols: string[], handlers: CryptoPriceHandlers = {}): Subscription {
    const subId = `crypto_chainlink_${++this.subscriptionIdCounter}`;

    const subscriptions = symbols.map(symbol => ({
      topic: 'crypto_prices_chainlink',
      type: 'update',
      filters: JSON.stringify({ symbol }),
    }));

    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);  // Store for reconnection

    const handler = (price: CryptoPrice) => {
      if (symbols.includes(price.symbol)) {
        handlers.onPrice?.(price);
      }
    };
    this.on('cryptoChainlinkPrice', handler);

    const subscription: Subscription = {
      id: subId,
      topic: 'crypto_prices_chainlink',
      type: 'update',
      unsubscribe: () => {
        this.off('cryptoChainlinkPrice', handler);

        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[CryptoChainlink] Error sending unsubscribe: ${error}`);
        }

        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);  // Remove from reconnection list
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  // ============================================================================
  // Equity Price Subscriptions
  // ============================================================================

  /**
   * Subscribe to equity price updates
   * @param symbols - Array of symbols (e.g., ['AAPL', 'GOOGL'])
   * @param handlers - Event handlers
   */
  subscribeEquityPrices(symbols: string[], handlers: EquityPriceHandlers = {}): Subscription {
    const subId = `equity_${++this.subscriptionIdCounter}`;

    const subscriptions = symbols.map(symbol => ({
      topic: 'equity_prices',
      type: 'update',
      filters: JSON.stringify({ symbol }),
    }));

    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);

    const handler = (price: EquityPrice) => {
      if (symbols.includes(price.symbol)) {
        handlers.onPrice?.(price);
      }
    };
    this.on('equityPrice', handler);

    const subscription: Subscription = {
      id: subId,
      topic: 'equity_prices',
      type: 'update',
      unsubscribe: () => {
        this.off('equityPrice', handler);

        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[EquityPrice] Error sending unsubscribe: ${error}`);
        }

        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  // ============================================================================
  // Comments Subscriptions
  // ============================================================================

  /**
   * Subscribe to comment and reaction events
   */
  subscribeComments(
    filter: { parentEntityId: number; parentEntityType: 'Event' | 'Series' },
    handlers: {
      onComment?: (comment: Comment) => void;
      onReaction?: (reaction: Reaction) => void;
    } = {}
  ): Subscription {
    const subId = `comments_${++this.subscriptionIdCounter}`;
    const filterStr = JSON.stringify({
      parentEntityID: filter.parentEntityId,
      parentEntityType: filter.parentEntityType,
    });

    const subscriptions = [
      { topic: 'comments', type: 'comment_created', filters: filterStr },
      { topic: 'comments', type: 'comment_removed', filters: filterStr },
      { topic: 'comments', type: 'reaction_created', filters: filterStr },
      { topic: 'comments', type: 'reaction_removed', filters: filterStr },
    ];

    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);

    const commentHandler = (comment: Comment) => handlers.onComment?.(comment);
    const reactionHandler = (reaction: Reaction) => handlers.onReaction?.(reaction);

    this.on('comment', commentHandler);
    this.on('reaction', reactionHandler);

    const subscription: Subscription = {
      id: subId,
      topic: 'comments',
      type: '*',
      unsubscribe: () => {
        this.off('comment', commentHandler);
        this.off('reaction', reactionHandler);

        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[Comments] Error sending unsubscribe: ${error}`);
        }

        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  // ============================================================================
  // RFQ Subscriptions
  // ============================================================================

  /**
   * Subscribe to RFQ (Request for Quote) events
   */
  subscribeRFQ(handlers: {
    onRequest?: (request: RFQRequest) => void;
    onQuote?: (quote: RFQQuote) => void;
  } = {}): Subscription {
    const subId = `rfq_${++this.subscriptionIdCounter}`;

    const subscriptions = [
      { topic: 'rfq', type: 'request_created' },
      { topic: 'rfq', type: 'request_edited' },
      { topic: 'rfq', type: 'request_canceled' },
      { topic: 'rfq', type: 'request_expired' },
      { topic: 'rfq', type: 'quote_created' },
      { topic: 'rfq', type: 'quote_edited' },
      { topic: 'rfq', type: 'quote_canceled' },
      { topic: 'rfq', type: 'quote_expired' },
    ];

    const subMsg = { subscriptions };
    this.sendSubscription(subMsg);
    this.subscriptionMessages.set(subId, subMsg);

    const requestHandler = (request: RFQRequest) => handlers.onRequest?.(request);
    const quoteHandler = (quote: RFQQuote) => handlers.onQuote?.(quote);

    this.on('rfqRequest', requestHandler);
    this.on('rfqQuote', quoteHandler);

    const subscription: Subscription = {
      id: subId,
      topic: 'rfq',
      type: '*',
      unsubscribe: () => {
        this.off('rfqRequest', requestHandler);
        this.off('rfqQuote', quoteHandler);

        try {
          this.sendUnsubscription({ subscriptions });
        } catch (error) {
          this.log(`[RFQ] Error sending unsubscribe: ${error}`);
        }

        this.subscriptions.delete(subId);
        this.subscriptionMessages.delete(subId);
      },
    };

    this.subscriptions.set(subId, subscription);
    return subscription;
  }

  // ============================================================================
  // Cache Access
  // ============================================================================

  /**
   * Get cached derived price for an asset
   */
  getPrice(assetId: string): PriceUpdate | undefined {
    return this.priceCache.get(assetId);
  }

  /**
   * Get all cached prices
   */
  getAllPrices(): Map<string, PriceUpdate> {
    return new Map(this.priceCache);
  }

  /**
   * Get cached orderbook for an asset
   */
  getBook(assetId: string): OrderbookSnapshot | undefined {
    return this.bookCache.get(assetId);
  }

  /**
   * Get cached last trade for an asset
   */
  getLastTrade(assetId: string): LastTradeInfo | undefined {
    return this.lastTradeCache.get(assetId);
  }

  // ============================================================================
  // Subscription Management
  // ============================================================================

  /**
   * Get all active subscriptions
   */
  getActiveSubscriptions(): Subscription[] {
    return Array.from(this.subscriptions.values());
  }

  /**
   * Unsubscribe from all subscriptions safely
   * Ensures cleanup completes even if individual unsubscribes fail
   */
  unsubscribeAll(): void {
    this.log(`[Service] Unsubscribing from ${this.subscriptions.size} subscriptions...`);

    const subscriptionsToRemove = Array.from(this.subscriptions.values());

    // Unsubscribe from each, catching errors to ensure all are processed
    for (const sub of subscriptionsToRemove) {
      try {
        sub.unsubscribe();
      } catch (error) {
        this.log(`[Service] Error unsubscribing ${sub.id}: ${error}`);
      }
    }

    this.subscriptions.clear();
    this.subscriptionMessages.clear();  // Clear reconnection list
  }

  // ============================================================================
  // Private Methods
  // ============================================================================

  private handleConnect(client: RealTimeDataClient): void {
    this.connected = true;
    this.log('Connected to WebSocket server');

    // Re-subscribe to all active subscriptions on reconnect
    if (this.subscriptionMessages.size > 0) {
      this.log(`Re-subscribing to ${this.subscriptionMessages.size} subscriptions...`);
      for (const [subId, msg] of this.subscriptionMessages) {
        this.log(`Re-subscribing: ${subId}`);
        this.client?.subscribe(msg);
      }
    }

    this.emit('connected');
  }

  private handleStatusChange(status: ConnectionStatus): void {
    this.log(`Connection status: ${status}`);

    if (status === ConnectionStatus.DISCONNECTED) {
      this.connected = false;
      this.emit('disconnected');
    } else if (status === ConnectionStatus.CONNECTED) {
      this.connected = true;
    }

    this.emit('statusChange', status);
  }

  private handleMessage(client: RealTimeDataClient, message: Message): void {
    this.log(`Received: ${message.topic}:${message.type}`);

    const payload = message.payload as Record<string, unknown>;

    switch (message.topic) {
      case 'clob_market':
        this.handleMarketMessage(message.type, payload, message.timestamp);
        break;

      case 'clob_user':
        this.handleUserMessage(message.type, payload, message.timestamp);
        break;

      case 'activity':
        this.handleActivityMessage(message.type, payload, message.timestamp);
        break;

      case 'crypto_prices':
        this.handleCryptoPriceMessage(payload, message.timestamp);
        break;

      case 'crypto_prices_chainlink':
        this.handleCryptoChainlinkPriceMessage(payload, message.timestamp);
        break;

      case 'equity_prices':
        this.handleEquityPriceMessage(payload, message.timestamp);
        break;

      case 'comments':
        this.handleCommentMessage(message.type, payload, message.timestamp);
        break;

      case 'rfq':
        this.handleRFQMessage(message.type, payload, message.timestamp);
        break;

      default:
        this.log(`Unknown topic: ${message.topic}`);
    }
  }

  private handleMarketMessage(type: string, payload: Record<string, unknown>, timestamp: number): void {
    switch (type) {
      case 'agg_orderbook': {
        const book = this.parseOrderbook(payload, timestamp);
        this.bookCache.set(book.assetId, book);
        this.emit('orderbook', book);
        break;
      }

      case 'price_change': {
        const change = this.parsePriceChange(payload, timestamp);
        this.emit('priceChange', change);
        break;
      }

      case 'last_trade_price': {
        const trade = this.parseLastTrade(payload, timestamp);
        this.lastTradeCache.set(trade.assetId, trade);
        this.emit('lastTrade', trade);
        break;
      }

      case 'tick_size_change': {
        const change = this.parseTickSizeChange(payload, timestamp);
        this.emit('tickSizeChange', change);
        break;
      }

      case 'market_created':
      case 'market_resolved': {
        const event: MarketEvent = {
          conditionId: payload.condition_id as string || '',
          type: type === 'market_created' ? 'created' : 'resolved',
          data: payload,
          timestamp,
        };
        this.emit('marketEvent', event);
        break;
      }
    }
  }

  private handleUserMessage(type: string, payload: Record<string, unknown>, timestamp: number): void {
    if (type === 'order') {
      const order: UserOrder = {
        orderId: payload.order_id as string || '',
        market: payload.market as string || '',
        asset: payload.asset as string || '',
        side: payload.side as 'BUY' | 'SELL',
        price: Number(payload.price) || 0,
        originalSize: Number(payload.original_size) || 0,
        matchedSize: Number(payload.matched_size) || 0,
        eventType: payload.event_type as 'PLACEMENT' | 'UPDATE' | 'CANCELLATION',
        timestamp,
      };
      this.emit('userOrder', order);
    } else if (type === 'trade') {
      const trade: UserTrade = {
        tradeId: payload.trade_id as string || '',
        market: payload.market as string || '',
        outcome: payload.outcome as string || '',
        price: Number(payload.price) || 0,
        size: Number(payload.size) || 0,
        side: payload.side as 'BUY' | 'SELL',
        status: payload.status as 'MATCHED' | 'MINED' | 'CONFIRMED' | 'RETRYING' | 'FAILED',
        timestamp,
        transactionHash: payload.transaction_hash as string | undefined,
      };
      this.emit('userTrade', trade);
    }
  }

  private handleActivityMessage(type: string, payload: Record<string, unknown>, timestamp: number): void {
    const trade: ActivityTrade = {
      asset: payload.asset as string || '',
      conditionId: payload.conditionId as string || '',
      eventSlug: payload.eventSlug as string || '',
      marketSlug: payload.slug as string || '',
      outcome: payload.outcome as string || '',
      price: Number(payload.price) || 0,
      side: payload.side as 'BUY' | 'SELL',
      size: Number(payload.size) || 0,
      timestamp: this.normalizeTimestamp(payload.timestamp) || timestamp,
      transactionHash: payload.transactionHash as string || '',
      trader: {
        name: payload.name as string | undefined,
        address: payload.proxyWallet as string | undefined,
      },
    };
    this.emit('activityTrade', trade);
  }

  private handleCryptoPriceMessage(payload: Record<string, unknown>, timestamp: number): void {
    const price: CryptoPrice = {
      symbol: payload.symbol as string || '',
      price: Number(payload.value) || 0,
      timestamp: this.normalizeTimestamp(payload.timestamp) || timestamp,
    };
    this.emit('cryptoPrice', price);
  }

  private handleCryptoChainlinkPriceMessage(payload: Record<string, unknown>, timestamp: number): void {
    const price: CryptoPrice = {
      symbol: payload.symbol as string || '',
      price: Number(payload.value) || 0,
      timestamp: this.normalizeTimestamp(payload.timestamp) || timestamp,
    };
    this.emit('cryptoChainlinkPrice', price);
  }

  private handleEquityPriceMessage(payload: Record<string, unknown>, timestamp: number): void {
    const price: EquityPrice = {
      symbol: payload.symbol as string || '',
      price: Number(payload.value) || 0,
      timestamp: this.normalizeTimestamp(payload.timestamp) || timestamp,
    };
    this.emit('equityPrice', price);
  }

  private handleCommentMessage(type: string, payload: Record<string, unknown>, timestamp: number): void {
    if (type.includes('comment')) {
      const comment: Comment = {
        id: payload.id as string || '',
        parentEntityId: payload.parentEntityID as number || 0,
        parentEntityType: payload.parentEntityType as 'Event' | 'Series',
        content: payload.content as string | undefined,
        author: payload.author as string | undefined,
        timestamp,
      };
      this.emit('comment', comment);
    } else if (type.includes('reaction')) {
      const reaction: Reaction = {
        id: payload.id as string || '',
        commentId: payload.commentId as string || '',
        type: payload.type as string || '',
        author: payload.author as string | undefined,
        timestamp,
      };
      this.emit('reaction', reaction);
    }
  }

  private handleRFQMessage(type: string, payload: Record<string, unknown>, timestamp: number): void {
    if (type.startsWith('request_')) {
      const status = type.replace('request_', '') as 'created' | 'edited' | 'canceled' | 'expired';
      const request: RFQRequest = {
        id: payload.id as string || '',
        market: payload.market as string || '',
        side: payload.side as 'BUY' | 'SELL',
        size: Number(payload.size) || 0,
        status,
        timestamp,
      };
      this.emit('rfqRequest', request);
    } else if (type.startsWith('quote_')) {
      const status = type.replace('quote_', '') as 'created' | 'edited' | 'canceled' | 'expired';
      const quote: RFQQuote = {
        id: payload.id as string || '',
        requestId: payload.request_id as string || '',
        price: Number(payload.price) || 0,
        size: Number(payload.size) || 0,
        status,
        timestamp,
      };
      this.emit('rfqQuote', quote);
    }
  }

  // Parsers

  private parseOrderbook(payload: Record<string, unknown>, timestamp: number): OrderbookSnapshot {
    const bidsRaw = payload.bids as Array<{ price: string; size: string }> || [];
    const asksRaw = payload.asks as Array<{ price: string; size: string }> || [];

    // Sort bids descending, asks ascending
    const bids = bidsRaw
      .map(l => ({ price: parseFloat(l.price), size: parseFloat(l.size) }))
      .sort((a, b) => b.price - a.price);

    const asks = asksRaw
      .map(l => ({ price: parseFloat(l.price), size: parseFloat(l.size) }))
      .sort((a, b) => a.price - b.price);

    const tokenId = payload.asset_id as string || '';
    return {
      tokenId,
      assetId: tokenId, // Backward compatibility
      market: payload.market as string || '',
      bids,
      asks,
      timestamp: this.normalizeTimestamp(payload.timestamp) || timestamp,
      tickSize: payload.tick_size as string || '0.01',
      minOrderSize: payload.min_order_size as string || '1',
      hash: payload.hash as string || '',
    };
  }

  private parsePriceChange(payload: Record<string, unknown>, timestamp: number): PriceChange {
    const changes = payload.price_changes as Array<{ price: string; size: string }> || [];
    return {
      assetId: payload.asset_id as string || '',
      changes,
      timestamp,
    };
  }

  private parseLastTrade(payload: Record<string, unknown>, timestamp: number): LastTradeInfo {
    return {
      assetId: payload.asset_id as string || '',
      price: parseFloat(payload.price as string) || 0,
      side: payload.side as 'BUY' | 'SELL' || 'BUY',
      size: parseFloat(payload.size as string) || 0,
      timestamp: this.normalizeTimestamp(payload.timestamp) || timestamp,
    };
  }

  private parseTickSizeChange(payload: Record<string, unknown>, timestamp: number): TickSizeChange {
    return {
      assetId: payload.asset_id as string || '',
      oldTickSize: payload.old_tick_size as string || '',
      newTickSize: payload.new_tick_size as string || '',
      timestamp,
    };
  }

  /**
   * Calculate derived price using Polymarket's display logic:
   * - If spread <= 0.10: use midpoint
   * - If spread > 0.10: use last trade price
   */
  private calculateDerivedPrice(assetId: string, book: OrderbookSnapshot): PriceUpdate | null {
    if (book.bids.length === 0 || book.asks.length === 0) {
      return null;
    }

    const bestBid = book.bids[0].price;
    const bestAsk = book.asks[0].price;
    const spread = bestAsk - bestBid;
    const midpoint = (bestBid + bestAsk) / 2;

    const lastTrade = this.lastTradeCache.get(assetId);
    const lastTradePrice = lastTrade?.price ?? midpoint;

    // Polymarket display logic
    const displayPrice = spread <= 0.10 ? midpoint : lastTradePrice;

    return {
      assetId,
      price: displayPrice,
      midpoint,
      spread,
      timestamp: book.timestamp,
    };
  }

  private sendSubscription(msg: { subscriptions: Array<{ topic: string; type: string; filters?: string; clob_auth?: ClobApiKeyCreds }> }): void {
    if (this.client && this.connected) {
      this.client.subscribe(msg);
    } else {
      this.log('Cannot subscribe: not connected');
    }
  }

  private sendUnsubscription(msg: { subscriptions: Array<{ topic: string; type: string; filters?: string }> }): void {
    if (this.client && this.connected) {
      try {
        this.client.unsubscribe(msg);
      } catch (error) {
        this.log(`[RTDS] Error sending unsubscription: ${error}`);
        // Don't throw - unsubscribe should be best-effort
      }
    }
  }

  private log(message: string): void {
    if (this.config.debug) {
      console.log(`[RealtimeService] ${message}`);
    }
  }

  /**
   * Normalize timestamp to milliseconds
   * Polymarket WebSocket returns timestamps in seconds, need to convert to milliseconds
   */
  private normalizeTimestamp(ts: unknown): number {
    if (typeof ts === 'string') {
      const parsed = parseInt(ts, 10);
      if (isNaN(parsed)) return Date.now();
      // If timestamp is in seconds (< 1e12), convert to milliseconds
      return parsed < 1e12 ? parsed * 1000 : parsed;
    }
    if (typeof ts === 'number') {
      // If timestamp is in seconds (< 1e12), convert to milliseconds
      return ts < 1e12 ? ts * 1000 : ts;
    }
    return Date.now();
  }
}
