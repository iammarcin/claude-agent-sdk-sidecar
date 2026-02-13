import { WebSocketServer } from 'ws';
import logger from './utils/logger.js';
import { handleIncomingMessage, handleConnectionClosed } from './utils/websocket-handler.js';

const WEBSOCKET_PATH = '/ws';
const PING_INTERVAL_MS = 30000;
const PONG_GRACE_PERIOD_MS = 15000;
let connectionCounter = 0;

function safeSend(ws, message, context) {
  try {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(message));
    }
  } catch (error) {
    logger.warn('Failed to send WebSocket message', {
      component: 'websocket-server',
      operation: 'send',
      error: error.message,
      ...context
    });
  }
}

export function initializeWebSocketServer(httpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: WEBSOCKET_PATH
  });

  wss.on('connection', (ws, req) => {
    const connectionId = ++connectionCounter;
    const remoteAddress = req.socket.remoteAddress;
    const remotePort = req.socket.remotePort;
    const userAgent = req.headers['user-agent'];

    logger.info('WebSocket connection established', {
      component: 'websocket-server',
      operation: 'connection_open',
      connectionId,
      remoteAddress,
      remotePort,
      userAgent
    });

    ws.isAlive = true;
    let lastPong = Date.now();

    safeSend(ws, {
      type: 'ready',
      timestamp: Date.now(),
      message: 'WebSocket connection established'
    }, { connectionId });

    const pingInterval = setInterval(() => {
      if (ws.readyState !== ws.OPEN) {
        clearInterval(pingInterval);
        return;
      }

      if (Date.now() - lastPong > PING_INTERVAL_MS + PONG_GRACE_PERIOD_MS) {
        logger.warn('Closing stale WebSocket connection due to missing pong', {
          component: 'websocket-server',
          operation: 'keepalive_timeout',
          connectionId,
          remoteAddress
        });
        clearInterval(pingInterval);
        ws.terminate();
        return;
      }

      safeSend(ws, {
        type: 'ping',
        timestamp: Date.now()
      }, { connectionId });
    }, PING_INTERVAL_MS);

    ws.on('message', (rawData) => {
      let payload;
      const rawMessage = rawData.toString();

      logger.debug('WebSocket message received', {
        component: 'websocket-server',
        operation: 'message_received',
        connectionId,
        messageLength: rawMessage.length
      });

      try {
        payload = JSON.parse(rawMessage);
      } catch (error) {
        logger.warn('Invalid JSON received from client', {
          component: 'websocket-server',
          operation: 'message_parse_error',
          connectionId,
          error: error.message
        });
        safeSend(ws, {
          type: 'error',
          echo: false,
          message: 'Invalid JSON payload'
        }, { connectionId });
        return;
      }

      if (!payload || typeof payload !== 'object') {
        safeSend(ws, {
          type: 'error',
          echo: false,
          message: 'Payload must be an object'
        }, { connectionId });
        return;
      }

      const { type } = payload;
      if (!type) {
        safeSend(ws, {
          type: 'error',
          echo: false,
          message: 'Message type is required'
        }, { connectionId });
        return;
      }

      if (type === 'pong') {
        lastPong = Date.now();
        ws.isAlive = true;
        logger.debug('Pong received from client', {
          component: 'websocket-server',
          operation: 'keepalive_pong',
          connectionId
        });
        return;
      }

      if (type === 'ping') {
        safeSend(ws, {
          type: 'pong',
          timestamp: Date.now()
        }, { connectionId });
        logger.debug('Responded to client ping', {
          component: 'websocket-server',
          operation: 'keepalive_ping_response',
          connectionId
        });
        return;
      }

      handleIncomingMessage(ws, payload, {
        connectionId,
        remoteAddress,
        remotePort,
        userAgent
      }).catch((error) => {
        logger.error('WebSocket message handler failed', {
          component: 'websocket-server',
          operation: 'message_handler_error',
          connectionId,
          messageType: type,
          error: error.message
        });
      });
    });

    ws.on('error', (error) => {
      logger.error('WebSocket connection error', {
        component: 'websocket-server',
        operation: 'connection_error',
        connectionId,
        error: error.message
      });
    });

    ws.on('close', (code, reasonBuffer) => {
      clearInterval(pingInterval);

      handleConnectionClosed(ws, {
        connectionId,
        remoteAddress,
        remotePort
      });

      const reason = reasonBuffer instanceof Buffer && reasonBuffer.length
        ? reasonBuffer.toString()
        : undefined;

      logger.info('WebSocket connection closed', {
        component: 'websocket-server',
        operation: 'connection_close',
        connectionId,
        code,
        reason
      });
    });
  });

  wss.on('error', (error) => {
    logger.error('WebSocket server error', {
      component: 'websocket-server',
      operation: 'server_error',
      error: error.message
    });
  });

  logger.info('WebSocket server initialized', {
    component: 'websocket-server',
    operation: 'startup',
    path: WEBSOCKET_PATH
  });

  return wss;
}

export default initializeWebSocketServer;
