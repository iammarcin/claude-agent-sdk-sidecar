// utils/image-client.js

/**
 * Image client module for image generation via backend /generate endpoint
 */

import { request } from 'undici';
import logger, { logBackendCall, logBackendResponse, logError } from './logger.js';
import { BACKEND_BASE_URL, BACKEND_TIMEOUT, AUTH_TOKEN } from './config.js';

/**
 * Call the FastAPI backend /generate endpoint for image creation
 *
 * Mirrors the callBackendChat() structure but targets the image pipeline.
 * Handles non-streaming JSON responses and extracts the final image URL.
 *
 * @param {Object} params - Image generation parameters
 * @param {string} params.prompt - Prompt to send to the backend image generator
 * @param {string} [params.model='gemini-flash'] - Backend image model identifier
 * @returns {Promise<{success: boolean, imageUrl?: string, error?: string, metadata?: Object}>}
 */
export async function callBackendImage(params) {
  const startTime = Date.now();
  const url = `${BACKEND_BASE_URL}/image/generate`;

  if (!params?.prompt || typeof params.prompt !== 'string') {
    const errorMessage = 'callBackendImage requires a prompt string';
    logger.error(errorMessage, {
      component: 'image-client',
      operation: 'callBackendImage'
    });
    return {
      success: false,
      error: errorMessage
    };
  }

  // Backend expects ImageGenerationRequest format
  const backendRequest = {
    prompt: params.prompt,
    settings: {
      image: {
        model: params.model || 'gemini-flash'
      }
    },
    customer_id: 1,  // Default customer for MCP tool calls
    save_to_db: true
  };

  logBackendCall('POST', url, {
    model: backendRequest.settings.image.model,
    promptLength: params.prompt.length,
    requestType: 'image'
  });

  logger.info('Calling backend image endpoint', {
    component: 'image-client',
    operation: 'callBackendImage',
    model: backendRequest.settings.image.model,
    promptLength: params.prompt.length
  });

  try {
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

    logger.debug('Image backend response received', {
      component: 'image-client',
      operation: 'callBackendImage',
      statusCode: response.statusCode,
      contentType: response.headers['content-type']
    });

    if (response.statusCode !== 200) {
      const errorBody = await response.body.text();
      const duration = Date.now() - startTime;

      logBackendResponse(response.statusCode, duration, null, {
        requestType: 'image',
        endpoint: '/generate'
      });

      logger.warn('Backend image endpoint returned non-200 status', {
        component: 'image-client',
        operation: 'callBackendImage',
        statusCode: response.statusCode,
        duration,
        errorBody: errorBody?.substring(0, 500)
      });

      return {
        success: false,
        error: `Backend returned ${response.statusCode}: ${errorBody}`
      };
    }

    const rawBody = await response.body.text();
    const duration = Date.now() - startTime;

    logBackendResponse(response.statusCode, duration, null, {
      requestType: 'image',
      endpoint: '/generate'
    });

    let parsed;
    try {
      parsed = JSON.parse(rawBody);
    } catch (parseError) {
      logError(parseError, {
        component: 'image-client',
        operation: 'callBackendImage',
        rawBody: rawBody?.substring(0, 500),
        duration
      });

      return {
        success: false,
        error: `Failed to parse backend image response: ${parseError.message}`
      };
    }

    // Backend returns APIResponse with data.image_url
    const finalUrl = parsed?.data?.image_url;

    if (typeof finalUrl !== 'string' || !finalUrl) {
      logger.error('Backend image response missing image_url', {
        component: 'image-client',
        operation: 'callBackendImage',
        parsedKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed) : typeof parsed,
        dataKeys: parsed?.data && typeof parsed.data === 'object' ? Object.keys(parsed.data) : typeof parsed?.data,
        duration
      });

      return {
        success: false,
        error: 'Backend response missing image URL'
      };
    }

    logger.info('Image URL extracted successfully', {
      component: 'image-client',
      operation: 'callBackendImage',
      imageUrlPreview: finalUrl.substring(0, 200),
      duration
    });

    return {
      success: true,
      imageUrl: finalUrl,
      metadata: {
        duration_ms: duration,
        statusCode: response.statusCode,
        model: backendRequest.settings.image.model
      }
    };

  } catch (error) {
    const duration = Date.now() - startTime;

    logError(error, {
      component: 'image-client',
      operation: 'callBackendImage',
      duration,
      params: {
        model: params?.model,
        promptLength: params?.prompt?.length
      }
    });

    return {
      success: false,
      error: `Backend image call failed: ${error.message}`
    };
  }
}
