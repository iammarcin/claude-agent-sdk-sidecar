import logger from './logger.js';
import { createClaudeStream } from './prompt.js';
import { createStreamContext, emitJsonChunkToWebSocket } from './streaming.js';
import { handleStreamEvent, flushAssistantContent, handleResultMessage } from './events.js';
import { backendMcpServer } from '../mcp/backend-tools.js';

const DEFAULT_ALLOWED_TOOLS = [
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'mcp__backend-integration__backend_generate_text',
  'mcp__backend-integration__backend_generate_image',
];

const DEFAULT_SETTING_SOURCES = ['user', 'project', 'local'];

const activeRequests = new Map();
const requestsByConnection = new WeakMap();

export function validateQueryMessage(message) {
  if (!message || typeof message !== 'object') {
    return { valid: false, error: 'Message must be an object' };
  }
  if (message.type !== 'query') {
    return { valid: false, error: 'Message type must be "query"' };
  }
  const requestId = message.request_id;
  if (!requestId || typeof requestId !== 'string' || requestId.trim().length === 0) {
    return { valid: false, error: 'request_id is required and must be a string' };
  }
  if (!message.prompt) {
    return { valid: false, error: 'prompt is required' };
  }
  if (typeof message.prompt !== 'string' && !Array.isArray(message.prompt)) {
    return { valid: false, error: 'prompt must be a string or an array' };
  }
  if (!message.options || typeof message.options !== 'object') {
    return { valid: false, error: 'options is required and must be an object' };
  }
  return { valid: true };
}

function buildClaudeOptions(options = {}) {
  const sessionId = options?.metadata?.session_id;

  const optionsToUse = {
    cwd: '/storage',
    allowedTools: DEFAULT_ALLOWED_TOOLS,
    mcpServers: {
      'backend-integration': backendMcpServer,
    },
    includePartialMessages: true,
    maxTurns: 20,
    permissionMode: 'acceptEdits',
    settingSources: DEFAULT_SETTING_SOURCES,
  };

  if (Array.isArray(options.settingSources)) {
    optionsToUse.settingSources = options.settingSources;
  }

  if (options.systemPrompt) {
    optionsToUse.systemPrompt = options.systemPrompt;
  } else {
    optionsToUse.systemPrompt = { type: 'preset', preset: 'claude_code' };
  }

  if (sessionId) {
    optionsToUse.resume = sessionId;
  }

  return optionsToUse;
}

function registerRequest(requestId, requestMeta) {
  activeRequests.set(requestId, requestMeta);

  const { ws } = requestMeta;
  let connectionRequests = requestsByConnection.get(ws);
  if (!connectionRequests) {
    connectionRequests = new Set();
    requestsByConnection.set(ws, connectionRequests);
  }
  connectionRequests.add(requestId);

  logger.info('Registered WebSocket request', {
    component: 'websocket-handler',
    operation: 'registerRequest',
    requestId,
    connectionId: requestMeta.connectionId,
    activeRequestCount: activeRequests.size,
  });
}

function unregisterRequest(requestId) {
  const requestMeta = activeRequests.get(requestId);
  if (!requestMeta) {
    return;
  }

  activeRequests.delete(requestId);

  const { ws } = requestMeta;
  const connectionRequests = requestsByConnection.get(ws);
  if (connectionRequests) {
    connectionRequests.delete(requestId);
    if (connectionRequests.size === 0) {
      requestsByConnection.delete(ws);
    }
  }

  logger.info('Unregistered WebSocket request', {
    component: 'websocket-handler',
    operation: 'unregisterRequest',
    requestId,
    connectionId: requestMeta.connectionId,
    activeRequestCount: activeRequests.size,
  });
}

function sendErrorMessage(ws, requestId, message, meta = {}) {
  const { code = 'websocket_error', fatal = false } = meta;

  const payload = {
    type: 'error',
    message,
    code,
    fatal,
  };

  emitJsonChunkToWebSocket(ws, payload, requestId, 'error');

  logger.warn('WebSocket error message sent', {
    component: 'websocket-handler',
    operation: 'sendErrorMessage',
    requestId,
    connectionId: meta.connectionId,
    error: message,
    code,
    fatal,
  });
}

async function processClaudeStream({ stream, ws, requestId, connectionId, streamContext, controller }) {
  const emit = (payload, contextLabel) => emitJsonChunkToWebSocket(ws, payload, requestId, contextLabel);
  let streamSessionId;
  let eventCounter = 0;

  try {
    for await (const message of stream) {
      eventCounter += 1;

      if (message.type === 'system' && message.subtype === 'init') {
        streamSessionId = message.session_id;
        const requestMeta = activeRequests.get(requestId);
        if (requestMeta) {
          requestMeta.streamSessionId = streamSessionId;
        }

        logger.info('Claude session initialized over WebSocket', {
          component: 'websocket-handler',
          operation: 'processClaudeStream',
          requestId,
          connectionId,
          sessionId: streamSessionId,
        });

        emit({ type: 'session', session_id: streamSessionId }, 'session identifier');
        continue;
      }

      if (message.type === 'stream_event') {
        handleStreamEvent(message.event, emit, streamContext, requestId);
        continue;
      }

      if (message.type === 'assistant') {
        flushAssistantContent(message.message, streamContext);
        continue;
      }

      if (message.type === 'result') {
        handleResultMessage(message, emit, streamContext, requestId);
        continue;
      }
    }

    emit({ type: 'end', status: 'completed' }, 'end event');

    logger.info('Claude stream completed over WebSocket', {
      component: 'websocket-handler',
      operation: 'processClaudeStream',
      requestId,
      connectionId,
      sessionId: streamSessionId,
      totalMessages: eventCounter,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      logger.warn('Claude stream aborted', {
        component: 'websocket-handler',
        operation: 'processClaudeStream',
        requestId,
        connectionId,
        sessionId: streamSessionId,
        reason: controller.signal.reason?.message || controller.signal.reason || 'aborted',
      });
      emit({ type: 'end', status: 'aborted', code: 'request_aborted' }, 'end event');
      return;
    }

    logger.error('Claude stream error', {
      component: 'websocket-handler',
      operation: 'processClaudeStream',
      requestId,
      connectionId,
      sessionId: streamSessionId,
      eventCounter,
      error: {
        message: error.message,
        name: error.name,
        code: error.code,
        type: error.type,
        stack: error.stack,
        cause: error.cause ? String(error.cause) : undefined,
        ...Object.keys(error)
          .filter(key => !['message', 'name', 'code', 'type', 'stack', 'cause'].includes(key))
          .reduce((acc, key) => ({ ...acc, [key]: error[key] }), {})
      }
    });
    emit({
      type: 'error',
      message: error.message || 'Claude stream failed',
      fatal: true,
      code: error.code || 'claude_stream_error',
      errorName: error.name,
      errorType: error.type,
      stackPreview: error.stack ? error.stack.substring(0, 500) : undefined,
      eventCounter
    }, 'stream error');
    emit({ type: 'end', status: 'error' }, 'end event');
    throw error;
  }
}

export async function handleQueryMessage(ws, message, meta = {}) {
  const requestId = message.request_id;
  const { prompt, options } = message;
  if (activeRequests.has(requestId)) {
    sendErrorMessage(ws, requestId, 'Request with this request_id is already in progress', {
      ...meta,
      code: 'duplicate_request'
    });
    return;
  }

  const validation = validateQueryMessage(message);
  if (!validation.valid) {
    sendErrorMessage(ws, requestId, validation.error, {
      ...meta,
      code: 'validation_error'
    });
    return;
  }

  const controller = new AbortController();
  const streamContext = createStreamContext();
  const requestMeta = {
    ws,
    controller,
    startTime: Date.now(),
    connectionId: meta.connectionId,
    promptPreview: typeof prompt === 'string' ? prompt.slice(0, 160) : undefined,
  };

  registerRequest(requestId, requestMeta);

  logger.info('Processing WebSocket query message', {
    component: 'websocket-handler',
    operation: 'handleQueryMessage',
    requestId,
    connectionId: meta.connectionId,
    hasPrompt: !!prompt,
  });

  let streamStarted = false;

  try {
    const optionsToUse = buildClaudeOptions(options);
    const stream = createClaudeStream(prompt, optionsToUse, controller.signal);

    streamStarted = true;
    await processClaudeStream({
      stream,
      ws,
      requestId,
      connectionId: meta.connectionId,
      streamContext,
      controller,
    });
  } catch (error) {
    if (!controller.signal.aborted) {
      logger.error('Failed to process WebSocket query', {
        component: 'websocket-handler',
        operation: 'handleQueryMessage',
        requestId,
        connectionId: meta.connectionId,
        error: error.message,
      });
      if (!streamStarted) {
        sendErrorMessage(ws, requestId, error.message || 'Failed to process WebSocket query', {
          ...meta,
          code: 'handle_query_error',
          fatal: true
        });
        emitJsonChunkToWebSocket(ws, { type: 'end', status: 'error' }, requestId, 'end event');
      }
    }
  } finally {
    unregisterRequest(requestId);
  }
}

export async function handleIncomingMessage(ws, payload, meta = {}) {
  if (!payload || typeof payload !== 'object') {
    sendErrorMessage(ws, undefined, 'Payload must be an object', {
      ...meta,
      code: 'invalid_payload'
    });
    return;
  }

  const { type } = payload;
  if (type === 'query') {
    await handleQueryMessage(ws, payload, meta);
    return;
  }

  const requestId = typeof payload.request_id === 'string' ? payload.request_id : undefined;
  sendErrorMessage(ws, requestId, `Unsupported message type: ${type}`, {
    ...meta,
    code: 'unsupported_message_type'
  });
}

export function handleConnectionClosed(ws, meta = {}) {
  const connectionRequests = requestsByConnection.get(ws);
  if (!connectionRequests || connectionRequests.size === 0) {
    return;
  }

  const requestIds = Array.from(connectionRequests);

  for (const requestId of requestIds) {
    const requestMeta = activeRequests.get(requestId);
    if (!requestMeta) {
      continue;
    }

    if (!requestMeta.controller.signal.aborted) {
      requestMeta.controller.abort(new Error('WebSocket connection closed'));
    }

    unregisterRequest(requestId);
  }

  requestsByConnection.delete(ws);

  logger.info('Cleaned up active requests after connection close', {
    component: 'websocket-handler',
    operation: 'handleConnectionClosed',
    connectionId: meta.connectionId,
    cleanedRequests: requestIds,
    remainingActiveRequests: activeRequests.size,
  });
}

export function getActiveRequestCount() {
  return activeRequests.size;
}
