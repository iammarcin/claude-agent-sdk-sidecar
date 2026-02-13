// utils/logger.js

/**
 * Logging infrastructure for Claude MCP Backend Integration
 * Provides structured JSON logging with Winston
 */

import winston from 'winston';
import path from 'path';
import { fileURLToPath } from 'url';

// ES module dirname workaround
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configuration from environment
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const NODE_ENV = process.env.NODE_ENV || 'development';

// Shared timestamp factory to ensure each transport uses a UTC ISO-8601 formatter
const utcTimestamp = () => winston.format.timestamp({ format: () => new Date().toISOString() });

// Configure transports
const transports = [];

// Console transport (always enabled)
transports.push(
  new winston.transports.Console({
    format: winston.format.combine(
      utcTimestamp(),
      winston.format.errors({ stack: true }),
      winston.format.json(),
      winston.format.colorize({ all: false })
    )
  })
);


// Generate timestamp for log filename (YYYYMMDD format)
const timestamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');

transports.push(
  new winston.transports.File({
    filename: `/storage/appLogs/${timestamp}-mcp-backend-error.log`,
    level: 'error',
    format: winston.format.combine(
      utcTimestamp(),
      winston.format.errors({ stack: true }),
      winston.format.json()
    )
  }),
  new winston.transports.File({
    filename: `/storage/appLogs/${timestamp}-mcp-backend.log`,
    format: winston.format.combine(
      utcTimestamp(),
      winston.format.json()
    )
  })
);


// Create logger instance
const logger = winston.createLogger({
  level: LOG_LEVEL,
  transports
});

// Initialization log
logger.info('Logger initialized', {
  component: 'logger',
  operation: 'initialization',
  logLevel: LOG_LEVEL,
  environment: NODE_ENV,
  transports: transports.map(t => t.constructor.name)
});

/**
 * Log MCP server lifecycle events
 * @param {string} event - Event name (e.g., 'initialization', 'tool_registered')
 * @param {Object} context - Additional context
 */
export function logMcpEvent(event, context = {}) {
  logger.debug('MCP lifecycle event', {
    component: 'backend-tools',
    operation: event,
    ...context
  });
}

/**
 * Log backend HTTP call initiation
 * @param {string} method - HTTP method
 * @param {string} url - Request URL
 * @param {Object} params - Request parameters (will be sanitized)
 */
export function logBackendCall(method, url, params = {}) {
  const sanitizedParams = { ...params };

  // Truncate prompt if present
  if (sanitizedParams.prompt && typeof sanitizedParams.prompt === 'string') {
    sanitizedParams.prompt = sanitizedParams.prompt.substring(0, 100) + '...';
  }
  if (sanitizedParams.message && typeof sanitizedParams.message === 'string') {
    sanitizedParams.message = sanitizedParams.message.substring(0, 100) + '...';
  }

  logger.info('Backend call initiated', {
    component: 'backend-client',
    operation: 'callBackendChat',
    method,
    url,
    params: sanitizedParams
  });
}

/**
 * Log backend HTTP response completion
 * @param {number} statusCode - HTTP status code
 * @param {number} duration - Duration in milliseconds
 * @param {number} chunks - Number of chunks received (for streaming)
 * @param {Object} additionalContext - Additional context
 */
export function logBackendResponse(statusCode, duration, chunks = null, additionalContext = {}) {
  const level = statusCode >= 200 && statusCode < 300 ? 'info' : 'warn';

  logger[level]('Backend response completed', {
    component: 'backend-client',
    operation: 'response',
    statusCode,
    duration_ms: duration,
    ...(chunks !== null && { chunks }),
    ...additionalContext
  });
}

/**
 * Log errors with full context
 * @param {Error|string} error - Error object or message
 * @param {Object} context - Additional context
 */
export function logError(error, context = {}) {
  const errorInfo = error instanceof Error ? {
    message: error.message,
    stack: error.stack,
    name: error.name
  } : {
    message: String(error)
  };

  logger.error('Error occurred', {
    component: context.component || 'unknown',
    operation: context.operation || 'unknown',
    error: errorInfo,
    ...context
  });
}

/**
 * Log stream consumption lifecycle events
 * @param {string} phase - Phase of stream consumption (started|chunk|complete)
 * @param {Object} context - Additional context
 */
export function logStreamEvent(phase, context = {}) {
  logger.debug(`Stream ${phase}`, {
    component: 'stream-consumer',
    operation: 'consumeStream',
    phase,
    timestamp: Date.now(),
    ...context
  });
}

// Export default logger for direct use
export default logger;
