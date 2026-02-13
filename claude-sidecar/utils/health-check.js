// utils/health-check.js

/**
 * Health check module for backend connectivity monitoring
 */

import { request } from 'undici';
import logger from './logger.js';
import { BACKEND_BASE_URL } from './config.js';

/**
 * Check if backend is healthy and accessible
 *
 * @returns {Promise<boolean>}
 */
export async function checkBackendHealth() {
  try {
    const response = await request(`${BACKEND_BASE_URL}/monitorback`, {
      method: 'GET',
      headersTimeout: 5000
    });

    const healthy = response.statusCode === 200;

    logger.info('Backend health check', {
      component: 'health-check',
      operation: 'checkBackendHealth',
      healthy,
      statusCode: response.statusCode
    });

    return healthy;
  } catch (error) {
    logger.error('Backend health check failed', {
      component: 'health-check',
      operation: 'checkBackendHealth',
      error: error.message
    });
    return false;
  }
}
