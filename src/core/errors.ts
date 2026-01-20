/**
 * Unified error handling for Polymarket SDK
 */

export enum ErrorCode {
  // Network errors
  NETWORK_ERROR = 'NETWORK_ERROR',
  TIMEOUT = 'TIMEOUT',
  RATE_LIMITED = 'RATE_LIMITED',

  // Authentication errors
  AUTH_FAILED = 'AUTH_FAILED',
  API_KEY_EXPIRED = 'API_KEY_EXPIRED',
  INVALID_SIGNATURE = 'INVALID_SIGNATURE',
  FORBIDDEN = 'FORBIDDEN',

  // Data errors
  MARKET_NOT_FOUND = 'MARKET_NOT_FOUND',
  WALLET_NOT_FOUND = 'WALLET_NOT_FOUND',
  INVALID_RESPONSE = 'INVALID_RESPONSE',

  // Trading errors
  INSUFFICIENT_BALANCE = 'INSUFFICIENT_BALANCE',
  ORDER_REJECTED = 'ORDER_REJECTED',
  ORDER_FAILED = 'ORDER_FAILED',
  ORDER_PARTIALLY_FILLED = 'ORDER_PARTIALLY_FILLED',
  MARKET_CLOSED = 'MARKET_CLOSED',

  // API errors
  API_ERROR = 'API_ERROR',

  // Internal errors
  INTERNAL_ERROR = 'INTERNAL_ERROR',

  // Configuration errors
  INVALID_CONFIG = 'INVALID_CONFIG',
}

/**
 * Error type classification for proper handling
 */
export enum ErrorType {
  /** Retryable network/rate limit errors */
  RETRYABLE = 'RETRYABLE',
  /** Fatal auth errors - should stop trading */
  FATAL_AUTH = 'FATAL_AUTH',
  /** Business logic errors - log and continue */
  BUSINESS_LOGIC = 'BUSINESS_LOGIC',
  /** Network errors - can retry with backoff */
  NETWORK = 'NETWORK',
  /** Unknown errors */
  UNKNOWN = 'UNKNOWN',
}

export class PolymarketError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public retryable: boolean = false,
    public originalError?: Error,
    public errorType?: ErrorType
  ) {
    super(message);
    this.name = 'PolymarketError';
  }

  /**
   * Create error from HTTP response status
   */
  static fromHttpError(status: number, body?: unknown): PolymarketError {
    const bodyMessage =
      body && typeof body === 'object' && 'message' in body
        ? String((body as { message: unknown }).message)
        : '';

    switch (status) {
      case 429:
        return new PolymarketError(
          ErrorCode.RATE_LIMITED,
          bodyMessage || 'Rate limited',
          true,
          undefined,
          ErrorType.RETRYABLE
        );
      case 401:
        return new PolymarketError(
          ErrorCode.AUTH_FAILED,
          bodyMessage || 'Authentication failed',
          false,
          undefined,
          ErrorType.FATAL_AUTH
        );
      case 403:
        return new PolymarketError(
          ErrorCode.FORBIDDEN,
          bodyMessage || 'Forbidden',
          false,
          undefined,
          ErrorType.FATAL_AUTH
        );
      case 404:
        return new PolymarketError(
          ErrorCode.MARKET_NOT_FOUND,
          bodyMessage || 'Resource not found',
          false,
          undefined,
          ErrorType.BUSINESS_LOGIC
        );
      case 400:
        return new PolymarketError(
          ErrorCode.INVALID_RESPONSE,
          bodyMessage || 'Bad request',
          false,
          undefined,
          ErrorType.BUSINESS_LOGIC
        );
      default:
        return new PolymarketError(
          ErrorCode.NETWORK_ERROR,
          bodyMessage || `HTTP ${status}`,
          status >= 500,
          undefined,
          status >= 500 ? ErrorType.RETRYABLE : ErrorType.NETWORK
        );
    }
  }
}

/**
 * Classify error type for proper handling
 */
export function classifyErrorType(error: unknown): ErrorType {
  if (error instanceof PolymarketError && error.errorType) {
    return error.errorType;
  }

  if (error instanceof PolymarketError) {
    switch (error.code) {
      case ErrorCode.RATE_LIMITED:
      case ErrorCode.TIMEOUT:
        return ErrorType.RETRYABLE;
      case ErrorCode.AUTH_FAILED:
      case ErrorCode.FORBIDDEN:
      case ErrorCode.API_KEY_EXPIRED:
      case ErrorCode.INVALID_SIGNATURE:
        return ErrorType.FATAL_AUTH;
      case ErrorCode.NETWORK_ERROR:
        return error.retryable ? ErrorType.RETRYABLE : ErrorType.NETWORK;
      case ErrorCode.ORDER_REJECTED:
      case ErrorCode.ORDER_FAILED:
      case ErrorCode.INSUFFICIENT_BALANCE:
      case ErrorCode.MARKET_CLOSED:
      case ErrorCode.MARKET_NOT_FOUND:
        return ErrorType.BUSINESS_LOGIC;
      default:
        return ErrorType.UNKNOWN;
    }
  }

  // Check for common network errors
  const errorMessage = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (errorMessage.includes('network') || errorMessage.includes('econnrefused') || errorMessage.includes('timeout')) {
    return ErrorType.NETWORK;
  }

  return ErrorType.UNKNOWN;
}

/**
 * Retry decorator for async functions
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: { maxRetries?: number; delay?: number } = {}
): Promise<T> {
  const { maxRetries = 3, delay = 1000 } = options;

  let lastError: Error | undefined;

  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error as Error;
      if (error instanceof PolymarketError && !error.retryable) {
        throw error;
      }
      if (i < maxRetries - 1) {
        await new Promise((r) => setTimeout(r, delay * Math.pow(2, i)));
      }
    }
  }

  throw lastError;
}
