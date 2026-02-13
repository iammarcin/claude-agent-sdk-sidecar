// utils/chat-client.js

/**
 * Chat client module for text generation via backend /chat endpoint
 */

import { request } from 'undici';
import logger, { logBackendCall, logBackendResponse, logError } from './logger.js';
import { BACKEND_BASE_URL, BACKEND_TIMEOUT, AUTH_TOKEN, SLOW_STREAM_THRESHOLD } from './config.js';
import { consumeStreamingResponse, consumeNonStreamingResponse } from './stream-consumer.js';

/**
 * Call the FastAPI backend /chat endpoint
 *
 * IMPORTANT: Backend expects specific request format with userInput structure
 *
 * @param {Object} params - Chat parameters
 * @param {string} params.prompt - The message/prompt to send
 * @param {string} [params.model='gpt-4o-mini'] - Model to use
 * @param {string} [params.ai_character='assistant'] - AI character to use
 *
 * @returns {Promise<{success: boolean, text?: string, error?: string, metadata?: Object}>}
 */
export async function callBackendChat(params) {
  const startTime = Date.now();
  const url = `${BACKEND_BASE_URL}/chat`;

  // Build backend request in ChatRequest format
  const backendRequest = {
    prompt: params.prompt,
    settings: {
      text: {
        ai_character: params.ai_character || 'assistant',
        model: params.model || 'gpt-4o-mini',
      }
    },
    customer_id: 1,  // Default customer for MCP tool calls
    stream: false
  };

  // Log call initiation
  logBackendCall('POST', url, {
    model: backendRequest.settings.text.model,
    ai_character: backendRequest.settings.text.ai_character,
    promptLength: params.prompt?.length
  });

  try {
    // Make HTTP request with proper timeout
    const response = await request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${AUTH_TOKEN}`
      },
      body: JSON.stringify(backendRequest),
      bodyTimeout: BACKEND_TIMEOUT,
      headersTimeout: BACKEND_TIMEOUT
    });

    // Log response status
    logger.debug('Response status received', {
      component: 'chat-client',
      operation: 'callBackendChat',
      statusCode: response.statusCode,
      contentType: response.headers['content-type']
    });

    // Handle non-200 status codes
    if (response.statusCode !== 200) {
      logger.warn('Backend returned non-200 status', {
        component: 'chat-client',
        statusCode: response.statusCode,
        duration: Date.now() - startTime
      });

      const errorBody = await response.body.text();
      return {
        success: false,
        error: `Backend returned ${response.statusCode}: ${errorBody}`
      };
    }

    // Determine if response is streaming
    const contentType = response.headers['content-type'] || '';
    const isStreaming = contentType.includes('text/event-stream') ||
      contentType.includes('application/x-ndjson') ||
      contentType.includes('application/stream+json');

    // CRITICAL: Properly await stream consumption
    let result;
    if (isStreaming) {
      result = await consumeStreamingResponse(response.body, startTime);
    } else {
      result = await consumeNonStreamingResponse(response.body, startTime);
    }

    // Log slow responses
    const duration = Date.now() - startTime;
    if (duration > SLOW_STREAM_THRESHOLD) {
      logger.warn('Slow backend response detected', {
        component: 'chat-client',
        operation: 'callBackendChat',
        duration,
        streaming: isStreaming
      });
    }

    // Log before returning
    logger.info('Returning result to caller', {
      component: 'chat-client',
      operation: 'callBackendChat',
      success: result.success,
      textLength: result.text?.length || 0,
      textPreview: result.text?.substring(0, 100),
      duration
    });

    return result;

  } catch (error) {
    const duration = Date.now() - startTime;
    logError(error, {
      component: 'chat-client',
      operation: 'callBackendChat',
      duration,
      params: { ...params, prompt: params.prompt?.substring(0, 100) }
    });

    return {
      success: false,
      error: `Backend call failed: ${error.message}`
    };
  }
}
