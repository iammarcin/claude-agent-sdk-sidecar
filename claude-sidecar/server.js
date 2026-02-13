/**
 * Claude Agent SDK sidecar HTTP server.
 * Hosts endpoints that receive frontend requests and proxy them to the Claude Agent SDK using structured streaming helpers.
 */
import express from 'express';
import cors from 'cors';
import bodyParser from 'body-parser';
import { existsSync, mkdirSync } from 'fs';
// require

import { JSON_STREAM_CONTENT_TYPE, createStreamContext, emitJsonChunk } from './utils/streaming.js';
import { createClaudeStream } from './utils/prompt.js';
import { handleStreamEvent, flushAssistantContent, handleResultMessage } from './utils/events.js';
import { backendMcpServer } from './mcp/backend-tools.js';
import logger from './utils/logger.js';
import { initializeWebSocketServer } from './websocket-server.js';


const app = express();
const PORT = 8099;
const STORAGE_DIR = '/storage';

const CLIENT_DISCONNECT_TIMEOUT = 300000; // 5 minutes

// Middleware
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.text({ limit: '10mb' }));

// Ensure storage directory exists
if (!existsSync(STORAGE_DIR)) {
    mkdirSync(STORAGE_DIR, { recursive: true });
}

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({ status: 'healthy', storage: STORAGE_DIR });
});

// Stream Claude responses
app.post('/api/stream', async (req, res) => {

    const { prompt, options = {} } = req.body || {};

    if (!prompt) {
        logger.warn('Request missing required prompt parameter', {
            component: 'server',
            operation: 'api_stream',
            hasBody: !!req.body
        });
        res.status(400).json({ success: false, error: 'prompt is required' });
        return;
    }

    const sessionId = options.metadata?.session_id;

    logger.info('Processing stream request', {
        component: 'server',
        operation: 'api_stream',
        hasPrompt: !!prompt,
        promptLength: typeof prompt === 'string' ? prompt.length : JSON.stringify(prompt).length,
        sessionId: sessionId || 'new',
        hasOptions: !!options
    });


    res.setHeader('Content-Type', JSON_STREAM_CONTENT_TYPE);
    res.setHeader('Transfer-Encoding', 'chunked');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    //res.write("{ type: 'session', message: 'Connection established' }");
    //res.flushHeaders();

    const controller = new AbortController();
    const abortReason = new Error('HTTP client connection closed');
    const handleClose = () => {
        logger.info('Request connection closed by client', {
            component: 'server',
            operation: 'api_stream',
            sessionId: sessionId || 'unknown'
        });

        // Don't abort immediately - let current operations complete
        // Only abort if client has been gone for a while
        setTimeout(() => {
            if (!controller.signal.aborted && !res.writableEnded) {
                logger.warn('Client still disconnected, aborting stream', {
                    component: 'server',
                    operation: 'api_stream',
                    sessionId: sessionId || 'unknown'
                });
                controller.abort(new Error('Client disconnected'));
            }
        }, CLIENT_DISCONNECT_TIMEOUT); // 5 minutes - long enough for image generation
    };
    /*const handleClose2 = () => {
        // the Claude Agent stream mid-flight when the client disconnects at the end
        // of a successful response.
        logger.info('Request connection closed by client - scheduling graceful abort', {
            component: 'server',
            operation: 'api_stream',
            sessionId: sessionId || 'unknown',
            abortDelay: 7000
        });
        setTimeout(() => {
            if (!controller.signal.aborted) {
                controller.abort(abortReason);
            }
        }, 7000);
    };*/
    req.on('close', handleClose);
    req.on('aborted', () => {
        logger.warn('Request stream aborted by client', {
            component: 'server',
            operation: 'api_stream',
            sessionId: sessionId || 'unknown'
        });
        if (!controller.signal.aborted) {
            controller.abort(abortReason);
        }
    });

    let streamSessionId;

    try {


        const optionsToUse = {
            cwd: "/storage",               // load CLAUDE.md, settings.json, agents/commands
            allowedTools: [
                "Read",
                "Write",
                "Edit",
                "Glob",
                "Grep",
                "WebSearch",
                "WebFetch",
                // Backend MCP tools (full name with mcp__ prefix)
                "mcp__backend-integration__backend_generate_text",
                "mcp__backend-integration__backend_generate_image",
                // Gmail MCP tools - all available tools
                // "mcp__gmail__*", - this won't work :(/*
                /*
                "mcp__gmail__send_email",
                "mcp__gmail__draft_email",
                "mcp__gmail__read_email",
                "mcp__gmail__search_emails",
                "mcp__gmail__delete_email",
                "mcp__gmail__list_email_labels",
                "mcp__gmail__create_label",
                "mcp__gmail__get_or_create_label",
                "mcp__gmail__download_attachment"
                */
            ],

            // Load stdio servers from .mcp.json file (relative to cwd)
            //mcpConfig: ".mcp.json",


            // Add SDK MCP server
            mcpServers: {
                'backend-integration': backendMcpServer
                /*
                // THIS WORKS! but i disable it as i don't use it - and it takes quite a bit of context
                "gmail": {
                    command: "npx",
                    args: ["@gongrzhe/server-gmail-autoauth-mcp"]
                    // Gmail MCP auto-discovers credentials in ~/.gmail-mcp/
                },
                */
            },

            //allowedTools: ["mcp__filesystem__list_files"]

            includePartialMessages: true,
            maxTurns: 20,                      // let the agent iterate a bit
            permissionMode: "acceptEdits",    // auto-approve file edits; safer than full bypass
            settingSources: ["user", "project", "local"], // mimic prior Claude Code defaults
            // hooks: { ... },                 // add PreToolUse / PostToolUse if you want
            // canUseTool: async (...) => ({ behavior:'allow', updatedInput: ... }),
        };

        logger.debug('MCP configuration', {
            component: 'server',
            operation: 'api_stream',
            cwd: optionsToUse.cwd,
            mcpConfig: optionsToUse.mcpConfig,
            mcpServerKeys: Object.keys(optionsToUse.mcpServers || {}),
            allowedToolsCount: optionsToUse.allowedTools.length
        });

        if (Array.isArray(options.settingSources)) {
            optionsToUse.settingSources = options.settingSources;
        }

        if (options.systemPrompt) {
            optionsToUse.systemPrompt = options.systemPrompt;
        } else {
            optionsToUse.systemPrompt = { type: "preset", preset: "claude_code" };
        }

        if (sessionId) {
            optionsToUse.resume = sessionId;
        }

        logger.debug('Building Claude Agent SDK query options', {
            component: 'server',
            operation: 'api_stream',
            sessionId: sessionId || 'unknown',
            allowedToolsCount: optionsToUse.allowedTools?.length,
            hasMcpServers: !!optionsToUse.mcpServers,
            mcpServerKeys: Object.keys(optionsToUse.mcpServers || {}),
            maxTurns: optionsToUse.maxTurns,
            permissionMode: optionsToUse.permissionMode
        });

        // Use streaming input mode with async generator
        const stream = createClaudeStream(prompt, optionsToUse, controller.signal);

        logger.debug('Claude Agent SDK query created, awaiting messages', {
            component: 'server',
            operation: 'api_stream',
            sessionId: sessionId || 'unknown'
        });

        const streamContext = createStreamContext();
        const emitHttpChunk = (payload, contextLabel) => emitJsonChunk(res, payload, streamContext, contextLabel);
        let eventCounter = 0;


        for await (const message of stream) {
            eventCounter += 1;
            /*
            if (eventCounter < 100) {
                logger.debug('Claude Agent message received', {
                    component: 'server',
                    operation: 'api_stream',
                    messageType: message.type,
                    messageSubtype: message.subtype || message.event?.type || '',
                    sessionId: message.session_id,
                    hasEvent: !!message.event,
                    fullMessage: JSON.stringify(message, null, 2)
                });
            }*/

            if (message.type === 'system' && message.subtype === 'init') {
                streamSessionId = message.session_id;
                logger.info('Claude Agent session initialized', {
                    component: 'server',
                    operation: 'api_stream',
                    sessionId: streamSessionId,
                    originalSessionId: sessionId
                });
                res.setHeader('X-Claude-Session-Id', streamSessionId);
                emitHttpChunk({ type: 'session', session_id: streamSessionId }, 'session identifier');
                continue;
            }

            if (message.type === 'stream_event') {
                handleStreamEvent(message.event, emitHttpChunk, streamContext);
                continue;
            }

            if (message.type === 'assistant') {
                flushAssistantContent(message.message, streamContext);
                continue;
            }

            if (message.type === 'result') {
                handleResultMessage(message, emitHttpChunk, streamContext);
                continue;
            }
        }

        logger.info('Claude Agent SDK stream completed', {
            component: 'server',
            operation: 'api_stream',
            sessionId: streamSessionId || sessionId || 'unknown',
            totalMessages: eventCounter,
            finalSessionId: streamSessionId
        });
    } catch (error) {
        if (controller.signal.aborted) {
            if (controller.signal.reason === abortReason) {
                logger.info('Stream ended after client closed connection', {
                    component: 'server',
                    operation: 'api_stream',
                    sessionId: streamSessionId || sessionId || 'unknown'
                });
            } else {
                logger.warn('Stream aborted by client', {
                    component: 'server',
                    operation: 'api_stream',
                    sessionId: streamSessionId || sessionId || 'unknown',
                    abortReason: controller.signal.reason?.message || String(controller.signal.reason)
                });
            }
        } else {
            logger.error('Stream error occurred', {
                component: 'server',
                operation: 'api_stream',
                sessionId: streamSessionId || sessionId || 'unknown',
                error: error.message,
                stack: error.stack
            });
            if (!res.headersSent) {
                res.write(`ERROR:${error.message}`);
            }
        }
    } finally {
        res.end();
    }
});

// Start server
const server = app.listen(PORT, '0.0.0.0', () => {
    logger.info('Claude Agent Sidecar API server started', {
        component: 'server',
        operation: 'startup',
        port: PORT,
        storageDirectory: STORAGE_DIR,
        environment: process.env.NODE_ENV || 'development',
        nodeVersion: process.version
    });

    // Log server startup with MCP integration details
    logger.info('MCP backend integration ready', {
        component: 'server',
        operation: 'startup',
        port: PORT,
        storage: STORAGE_DIR,
        environment: process.env.NODE_ENV || 'development'
    });
});

initializeWebSocketServer(server);
logger.info('WebSocket server initialized and attached to HTTP server', {
    component: 'server',
    operation: 'startup',
    port: PORT,
    path: '/ws'
});

// Graceful shutdown
process.on('SIGTERM', () => {
    logger.info('Received SIGTERM, shutting down gracefully', {
        component: 'server',
        operation: 'shutdown'
    });
    process.exit(0);
});

process.on('SIGINT', () => {
    logger.info('Received SIGINT, shutting down gracefully', {
        component: 'server',
        operation: 'shutdown'
    });
    process.exit(0);
});
