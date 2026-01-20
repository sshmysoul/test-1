/**
 * Simple File Logger for Trading Scripts
 *
 * 记录所有日志到文件，支持日志级别和自动轮转
 */

import * as fs from 'fs';
import * as path from 'path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LoggerConfig {
  /** 日志文件路径 (默认: logs/app.log) */
  logFile?: string;
  /** 最小日志级别 (默认: info) */
  level?: LogLevel;
  /** 是否同时输出到控制台 (默认: false) */
  console?: boolean;
  /** 最大文件大小 MB (默认: 10) */
  maxSizeMB?: number;
  /** 是否包含时间戳 (默认: true) */
  timestamp?: boolean;
}

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export class FileLogger {
  private logFile: string;
  private level: LogLevel;
  private toConsole: boolean;
  private maxSizeBytes: number;
  private timestamp: boolean;
  private stream: fs.WriteStream | null = null;

  constructor(config: LoggerConfig = {}) {
    const logsDir = path.join(process.cwd(), 'logs');

    // 确保 logs 目录存在
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }

    this.logFile = config.logFile || path.join(logsDir, 'app.log');
    this.level = config.level || 'info';
    this.toConsole = config.console ?? false;
    this.maxSizeBytes = (config.maxSizeMB || 10) * 1024 * 1024;
    this.timestamp = config.timestamp ?? true;

    this.openStream();
  }

  private openStream(): void {
    this.stream = fs.createWriteStream(this.logFile, { flags: 'a' });
  }

  private checkRotation(): void {
    try {
      const stats = fs.statSync(this.logFile);
      if (stats.size > this.maxSizeBytes) {
        this.stream?.end();

        // 轮转: app.log -> app.log.1
        const rotatedFile = `${this.logFile}.1`;
        if (fs.existsSync(rotatedFile)) {
          fs.unlinkSync(rotatedFile);
        }
        fs.renameSync(this.logFile, rotatedFile);

        this.openStream();
      }
    } catch {
      // 文件不存在，忽略
    }
  }

  private formatMessage(level: LogLevel, message: string, data?: any): string {
    const parts: string[] = [];

    if (this.timestamp) {
      parts.push(`[${new Date().toISOString()}]`);
    }

    parts.push(`[${level.toUpperCase()}]`);
    parts.push(message);

    if (data !== undefined) {
      if (data instanceof Error) {
        parts.push(`${data.message}\n${data.stack}`);
      } else if (typeof data === 'object') {
        try {
          parts.push(JSON.stringify(data));
        } catch {
          parts.push(String(data));
        }
      } else {
        parts.push(String(data));
      }
    }

    return parts.join(' ');
  }

  private shouldLog(level: LogLevel): boolean {
    return LOG_LEVELS[level] >= LOG_LEVELS[this.level];
  }

  private write(level: LogLevel, message: string, data?: any): void {
    if (!this.shouldLog(level)) return;

    const formatted = this.formatMessage(level, message, data);

    // 写入文件
    this.checkRotation();
    this.stream?.write(formatted + '\n');

    // 可选输出到控制台
    if (this.toConsole) {
      const consoleFn = level === 'error' ? console.error :
                        level === 'warn' ? console.warn : console.log;
      consoleFn(formatted);
    }
  }

  debug(message: string, data?: any): void {
    this.write('debug', message, data);
  }

  info(message: string, data?: any): void {
    this.write('info', message, data);
  }

  warn(message: string, data?: any): void {
    this.write('warn', message, data);
  }

  error(message: string, data?: any): void {
    this.write('error', message, data);
  }

  /** 记录 WebSocket 事件 */
  ws(event: string, data?: any): void {
    this.write('info', `[WS] ${event}`, data);
  }

  /** 记录交易事件 */
  trade(event: string, data?: any): void {
    this.write('info', `[TRADE] ${event}`, data);
  }

  /** 记录持仓事件 */
  position(event: string, data?: any): void {
    this.write('info', `[POSITION] ${event}`, data);
  }

  /** 关闭日志流 */
  close(): void {
    this.stream?.end();
    this.stream = null;
  }

  /** 获取日志文件路径 */
  getLogFile(): string {
    return this.logFile;
  }
}

// 全局单例
let globalLogger: FileLogger | null = null;

export function getLogger(config?: LoggerConfig): FileLogger {
  if (!globalLogger) {
    globalLogger = new FileLogger(config);
  }
  return globalLogger;
}

export function createLogger(name: string, config?: LoggerConfig): FileLogger {
  const logsDir = path.join(process.cwd(), 'logs');
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }

  return new FileLogger({
    ...config,
    logFile: path.join(logsDir, `${name}.log`),
  });
}
