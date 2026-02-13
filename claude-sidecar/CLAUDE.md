# Claude Sidecar Operations Guide

## Purpose
- Hosts the Claude Agent SDK inside Docker to serve HTTP + WebSocket APIs for the rest of the stack.
- Acts as an MCP bridge so Claude can reach FastAPI backend tools for chat + image generation.
- Persists agent state and logs under `/storage` (mounted volume shared with other services).

## Bootstrapping
- Node service entrypoint: `server.js` (Express HTTP) + `websocket-server.js` (ws server attached to HTTP server).
- Start locally: `cd docker/claude-sidecar && npm install && npm start` (or `node server.js`).
- Required env vars before starting:
  - `ANTHROPIC_API_KEY` – used implicitly by `@anthropic-ai/claude-agent-sdk`.
  - `MY_AUTH_BEARER_TOKEN` – bearer token required by backend clients (throws on startup if missing).
  - Optional tunables: `BACKEND_BASE_URL` (default `http://backend:8000`), `BACKEND_TIMEOUT_MS` (default 120000), `LOG_LEVEL`.
- Runtime directories: container ensures `/storage`, `/storage/appLogs`, `/home/node/.claude` exist; logs write to `/storage/appLogs/<date>-mcp-backend.log`.
- Dockerfile base: `node:22-bookworm-slim`, installs bash + CLI helpers (`ripgrep`, `fd`, git, tini). Entry command `tini -- node server.js`.

## HTTP API (`server.js`)
- Port `8099`, CORS + JSON body parsing (10 MB limit).
- `GET /health` → `{ status, storage }` for container monitoring.
- `POST /api/stream`
  - Body: `{ prompt, options? }`. `prompt` may be string or Claude content array.
  - Builds Claude Agent stream with:
    - `cwd: "/storage"` (loads project CLAUDE.md/settings).
    - Allowed tools: file ops (`Read|Write|Edit|Glob|Grep`), web (`WebSearch|WebFetch`), backend MCP tools (`mcp__backend-integration__backend_generate_{text,image}`).
    - MCP servers: `backend-integration` (see below).
    - Defaults `systemPrompt` to `{ type: 'preset', preset: 'claude_code' }`; resumes session if `options.metadata.session_id` provided.
    - Auto-approve edits via `permissionMode: "acceptEdits"`, `maxTurns: 20`, `includePartialMessages: true`.
  - Streams NDJSON with `Content-Type: application/x-ndjson; charset=utf-8`. Helper pipeline:
    - `utils/streaming.js` provides chunk writers + WebSocket emitters.
    - `utils/prompt.js` normalizes prompts, keeps generator alive for MCP callbacks.
    - `utils/events.js` interprets Claude stream events (text + reasoning deltas, tool use summaries, final result/costs).
  - Client disconnect handling: request `close` schedules abort after 5 min; `aborted` triggers immediate abort.
  - Response ends with `res.end()` even on errors; errors log via `winston` and flush `ERROR:<message>` if headers not sent.

## WebSocket API (`websocket-server.js` + `utils/websocket-handler.js`)
- Mounts on `/ws` using `ws` library.
- Connection lifecycle:
  - On connect, assigns incrementing `connectionId`, sends `{ type: 'ready' }`.
  - Ping every 30 s, expect pong within 45 s total; otherwise terminate.
- Message contract:
  - Expect JSON objects. `type === 'query'` triggers Claude stream.
  - Payload shape validated in `validateQueryMessage` (requires `requestId`, `prompt`, `options`).
  - Builds same options as HTTP path; tracks per-request AbortController + stream context.
  - Emits session, deltas, tool events, final summary, and `{ type: 'end', status }` messages tagged with `requestId` for client correlation.
  - Errors sent as `{ type: 'error', code, fatal? }`.
- Cleanup: `handleConnectionClosed` aborts any in-flight requests for that socket.
- Use `getActiveRequestCount()` if you need introspection (e.g., tests/metrics).

## MCP Integration (`mcp/backend-tools.js`)
- Creates in-process MCP server named `backend-integration` registered with Claude Agent.
- Tools exposed:
  - `backend_generate_text`
    - Inputs: `prompt` (required string), optional `model`, `ai_character` (defaults `gpt-5-nano` + `assistant` if unspecified by caller).
    - Calls `callBackendChat` (see below). Returns backend text as tool result or emits formatted error message for Claude UI.
    - Rich logging around invocation + backend response metadata.
  - `backend_generate_image`
    - Inputs: `prompt` (required), optional `model` (default `gemini-flash`).
    - `Promise.race` with 60 s timeout around `callBackendImage`. On success returns markdown string with inline image + link; errors generate markdown failure guidance.
- Both tools emit structured logs using helper `logMcpEvent` + `logError`.

## Backend client helpers (`utils/*.js`)
- `config.js`
  - Pulls env config. Throws if `MY_AUTH_BEARER_TOKEN` absent (prevents silent backend calls).
  - `SLOW_STREAM_THRESHOLD = 50000` ms used to warn on slow responses.
- `chat-client.js`
  - POST `/chat` on backend (`BACKEND_BASE_URL`). Wraps prompt in `userInput.prompt[{type:'text'}]` with optional `model` + `ai_character` inside `userSettings.text`.
  - Detects streaming via `content-type` (SSE/NDJSON) and delegates to stream consumers.
  - Logs request + response metadata; truncates prompt for logs.
- `image-client.js`
  - POST `/generate` with image-specific payload; expects JSON with `message.result.finalUrl`.
  - Returns `{ success, imageUrl, metadata }` or friendly error text.
- `health-check.js`
  - `GET /monitorback` to confirm backend availability; returns boolean.
- `stream-consumer.js`
  - `consumeStreamingResponse(body, startTime)` reads Node readable stream, handles NDJSON/SSE/plan text fallbacks, accumulates text, logs chunk diagnostics, resolves once stream ends.
  - `consumeNonStreamingResponse` handles JSON bodies via `.text()` fallback.
- `streaming.js`
  - Shared helpers for HTTP + WebSocket streaming (context aggregator for deltas, chunk emitters, WebSocket wrappers).
- `events.js`
  - Manages stream events: tracks content blocks, aggregates reasoning vs text, logs tool results, emits `claudeToolUse` + `claudeCodeFinalResult` payloads with usage/cost info.

## Logging
- All modules share Winston logger (`utils/logger.js`).
  - Console + two file transports (general + error) with UTC timestamps.
  - Honors `LOG_LEVEL`; defaults to `info`.
  - Helper exports: `logMcpEvent`, `logBackendCall`, `logBackendResponse`, `logError`, `logStreamEvent`.
- Expect verbose debug logs if you temporarily set `LOG_LEVEL=debug` (useful for stream parsing issues).

## Storage / Files
- `/storage` volume contains:
  - Project files + CLAUDE.md loaded by SDK when executing tools.
  - `/storage/appLogs` for log files (ensure host bind mount persists them).
  - MCP + Claude session state.
- `claude.json` (in repo) mirrors local desktop config—kept for reference when syncing settings.

## Maintenance Tips
- Keep dependencies pinned in `package.json`; run `npm outdated` periodically.
- When updating Claude Agent SDK or MCP tool surface, verify both HTTP and WS flows (they share event handlers).
- If backend API changes, update `callBackendChat` / `callBackendImage` schemas and adjust MCP prompts to guide tool usage.
- For new MCP tools, register them in `backendMcpServer` and extend `allowedTools` arrays in HTTP + WS handlers.
- Review `/storage/appLogs` when debugging timeouts or tool failures; logs include toolUseId correlation IDs.
- Ensure CLAUDE.md stays <200 lines, bullet-oriented, and update whenever workflows change (per best-practice doc).
