// utils/config.js

/**
 * Configuration module for backend client
 *
 * Contains all configuration constants and initialization logic
 */

import logger from './logger.js';

// Configuration constants
export const BACKEND_BASE_URL = process.env.BACKEND_BASE_URL || 'http://backend:8000';
export const BACKEND_TIMEOUT = parseInt(process.env.BACKEND_TIMEOUT_MS || '120000');
export const AUTH_TOKEN = process.env.MY_AUTH_BEARER_TOKEN;
export const SLOW_STREAM_THRESHOLD = 50000; // 50 seconds

// Validate critical environment variables
if (!AUTH_TOKEN) {
  logger.error('MY_AUTH_BEARER_TOKEN not set', {
    component: 'config',
    operation: 'initialization'
  });
  throw new Error('MY_AUTH_BEARER_TOKEN environment variable is required');
}

logger.info('Backend client configuration initialized', {
  component: 'config',
  operation: 'initialization',
  baseUrl: BACKEND_BASE_URL,
  timeout: BACKEND_TIMEOUT
});
