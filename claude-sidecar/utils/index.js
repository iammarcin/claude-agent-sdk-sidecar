// utils/index.js

/**
 * Main backend client module
 *
 * Exports all backend client functionality from individual modules
 * for backward compatibility and easy importing.
 */

// Import and re-export all functionality
export { callBackendChat } from './chat-client.js';
export { callBackendImage } from './image-client.js';
export { checkBackendHealth } from './health-check.js';
export { consumeStreamingResponse, consumeNonStreamingResponse } from './stream-consumer.js';

// Re-export config for advanced usage
export {
  BACKEND_BASE_URL,
  BACKEND_TIMEOUT,
  AUTH_TOKEN,
  SLOW_STREAM_THRESHOLD
} from './config.js';
