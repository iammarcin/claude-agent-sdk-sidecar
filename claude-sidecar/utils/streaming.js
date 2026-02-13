// utils/streaming.js

/**
 * Streaming utilities for the Claude sidecar server.
 * Maintains shared constants and helpers that manage the lifecycle of chunked NDJSON responses.
 */
import logger from './logger.js';

export const JSON_STREAM_CONTENT_TYPE = 'application/x-ndjson; charset=utf-8';

/**
 * Writes a JSON payload as an NDJSON chunk to the response stream while handling backpressure.
 * @param {import('http').ServerResponse} res - Outgoing HTTP response stream.
 * @param {unknown} payload - Arbitrary JSON-serializable data to send to the client.
 * @param {string} [contextLabel='chunk'] - Identifier included in log messages for situational awareness.
 */
export function writeJsonChunk(res, payload, contextLabel = 'chunk') {
  try {
    const serialized = JSON.stringify(payload);
    if (!res.write(`${serialized}\n`)) {
      logger.warn('Backpressure detected while writing chunk', {
        component: 'streaming-utils',
        operation: 'writeJsonChunk',
        contextLabel,
        payloadSize: serialized.length
      });
    }
  } catch (serializationError) {
    logger.error('Failed to serialize JSON payload', {
      component: 'streaming-utils',
      operation: 'writeJsonChunk',
      contextLabel,
      error: serializationError.message,
      payloadType: typeof payload
    });
  }
}

/**
 * Creates a new context object that tracks stream state spanning multiple events.
 * @returns {{
 *   blocks: Map<number, { type: string | undefined, id: string | undefined, name: string | undefined, content: string, jsonFragments: string[] }>,
 *   currentMessageId: string | null,
 *   currentMessageRole: string | null,
 *   aggregatedText: string,
 *   aggregatedReasoning: string,
 *   toolUses: Array<{ type: string, toolName: string | undefined, toolId: string | undefined, input: Record<string, unknown> | null }>
 * }} Fresh stream context ready to receive Claude events.
 */
export function createStreamContext() {
  return {
    blocks: new Map(),
    currentMessageId: null,
    currentMessageRole: null,
    aggregatedText: '',
    aggregatedReasoning: '',
    toolUses: [],
  };
}

/**
 * Emits a payload to the response stream using the shared JSON chunk writer.
 * @param {import('http').ServerResponse} res - Outgoing HTTP response stream.
 * @param {unknown} payload - JSON-serializable data to send to the client.
 * @param {ReturnType<typeof createStreamContext>} context - Mutable stream context for accumulating state.
 * @param {string} [contextLabel='chunk'] - Identifier included in log messages for situational awareness.
 */
export function emitJsonChunk(res, payload, context, contextLabel = 'chunk') {
  writeJsonChunk(res, payload, contextLabel);
}

/**
 * Emits a JSON payload over a WebSocket connection, optionally attaching a requestId for correlation.
 * @param {import('ws').WebSocket} ws - Active WebSocket connection.
 * @param {unknown} payload - JSON-serializable data to send to the client.
 * @param {string | undefined} requestId - Correlation identifier to attach to the payload when provided.
 * @param {string} [contextLabel='chunk'] - Identifier included in log messages for situational awareness.
 */
export function emitJsonChunkToWebSocket(ws, payload, requestId, contextLabel = 'chunk') {
  if (!ws || typeof ws.send !== 'function') {
    logger.warn('Cannot emit WebSocket chunk - invalid connection', {
      component: 'streaming-utils',
      operation: 'emitJsonChunkToWebSocket',
      contextLabel
    });
    return;
  }

  const openState = typeof ws.OPEN === 'number' ? ws.OPEN : 1;

  if (ws.readyState !== openState) {
    logger.warn('Cannot emit WebSocket chunk - socket not open', {
      component: 'streaming-utils',
      operation: 'emitJsonChunkToWebSocket',
      contextLabel,
      readyState: ws.readyState
    });
    return;
  }

  try {
    const payloadWithId = requestId ? { ...payload, request_id: requestId } : payload;
    const serialized = JSON.stringify(payloadWithId);

    ws.send(serialized, (error) => {
      if (error) {
        logger.error('WebSocket send error', {
          component: 'streaming-utils',
          operation: 'emitJsonChunkToWebSocket',
          contextLabel,
          requestId,
          error: error.message
        });
      }
    });

    logger.debug('WebSocket chunk emitted', {
      component: 'streaming-utils',
      operation: 'emitJsonChunkToWebSocket',
      contextLabel,
      requestId,
      payloadSize: serialized.length
    });
  } catch (serializationError) {
    logger.error('Failed to serialize payload for WebSocket emission', {
      component: 'streaming-utils',
      operation: 'emitJsonChunkToWebSocket',
      contextLabel,
      requestId,
      error: serializationError.message
    });
  }
}
