# Claude Agent SDK Sidecar

A production-ready containerized sidecar service that wraps the [Claude Agent SDK](https://docs.anthropic.com/en/docs/agents-and-tools/claude-agent-sdk) behind HTTP and WebSocket APIs. Designed to run as a Docker container alongside a FastAPI backend, it enables AI-powered agents to execute tasks with file operations, web search, and backend-generated content (text and images) via MCP tool integration.

## Why This Project

Most Claude Agent SDK examples are simple scripts. This project takes a different approach — it packages the SDK into a **production-grade microservice** with:

- **Dual API surface** (REST + WebSocket) for flexible client integration
- **NDJSON streaming** for real-time token delivery to frontends
- **MCP bridge** that exposes backend services as tools Claude can invoke autonomously
- **Session management** with resume support across requests
- **Docker-first design** with non-root execution, health checks, and persistent storage
- **Structured logging** (Winston) with request correlation for observability

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│  Clients (Frontend / API consumers)                              │
└────────────┬─────────────────────────────┬───────────────────────┘
             │ HTTP                         │ WebSocket
             ▼                             ▼
┌────────────────────────┐     ┌────────────────────────────┐
│  POST /api/stream      │     │  ws://host:8099/ws         │
│  GET  /health          │     │  • query messages           │
│  (Express, port 8099)  │     │  • ping/pong keepalive      │
└────────────┬───────────┘     └────────────┬───────────────┘
             │                              │
             └──────────────┬───────────────┘
                            ▼
              ┌──────────────────────────┐
              │   Claude Agent SDK       │
              │   (stream + tool loop)   │
              └──────┬──────────┬────────┘
                     │          │
          ┌──────────┘          └──────────┐
          ▼                               ▼
┌──────────────────┐          ┌─────────────────────────┐
│  Built-in Tools  │          │  MCP Tools (in-process)  │
│  Read, Write,    │          │  backend_generate_text   │
│  Edit, Glob,     │          │  backend_generate_image  │
│  Grep, WebSearch,│          └────────────┬─────────────┘
│  WebFetch        │                       │
└──────────────────┘                       ▼
                              ┌─────────────────────────┐
                              │  FastAPI Backend         │
                              │  /chat  /image/generate  │
                              └─────────────────────────┘
```

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Node.js 22 (ES modules) |
| HTTP | Express 4 |
| WebSocket | ws 8 |
| AI | @anthropic-ai/claude-agent-sdk |
| HTTP Client | undici |
| Validation | Zod |
| Logging | Winston |
| Container | Docker (node:22-bookworm-slim) |
| Process Manager | tini |

## Project Structure

```
claude-sidecar/
├── server.js                 # HTTP server entry point, /api/stream endpoint
├── websocket-server.js       # WebSocket server initialization + lifecycle
├── Dockerfile                # Production container definition
├── package.json
├── mcp/
│   └── backend-tools.js      # MCP server with backend integration tools
└── utils/
    ├── config.js             # Environment validation + constants
    ├── logger.js             # Winston logging setup + helpers
    ├── prompt.js             # Prompt normalization + stream orchestration
    ├── streaming.js          # NDJSON chunk writers for HTTP + WebSocket
    ├── events.js             # Claude stream event interpretation
    ├── chat-client.js        # Backend /chat HTTP client
    ├── image-client.js       # Backend /image/generate HTTP client
    ├── stream-consumer.js    # NDJSON/SSE response parser
    ├── websocket-handler.js  # WebSocket message routing + cleanup
    └── health-check.js       # Backend availability monitor
```

## Key Features

### Streaming API (HTTP)

`POST /api/stream` accepts a prompt and streams NDJSON events back in real time:

```bash
curl -N -X POST http://localhost:8099/api/stream \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Create a Python script that sorts a CSV file by column"}'
```

Response stream (NDJSON):
```json
{"type":"session","session_id":"sess_abc123"}
{"type":"delta","subtype":"text","text":"I'll create a Python script..."}
{"type":"claude_tool_use","tool_name":"Write","tool_input":{"file_path":"/storage/sort_csv.py"}}
{"type":"claude_code_final_result","cost_usd":0.003,"duration_ms":4200}
```

### WebSocket API

Real-time bidirectional communication with request correlation:

```javascript
const ws = new WebSocket('ws://localhost:8099/ws');

ws.onopen = () => {
  ws.send(JSON.stringify({
    type: 'query',
    request_id: 'req-001',
    prompt: 'Generate an image of a mountain landscape',
    options: {}
  }));
};

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  // Messages tagged with request_id for correlation
  console.log(msg.type, msg);
};
```

### MCP Backend Integration

The sidecar registers an in-process MCP server that exposes backend capabilities as tools Claude can autonomously invoke:

- **`backend_generate_text`** — routes prompts to a FastAPI `/chat` endpoint with configurable model and AI character
- **`backend_generate_image`** — generates images via `/image/generate` with timeout protection and markdown-formatted responses

### Session Resume

Requests can include a `session_id` to resume prior conversations, maintaining context across multiple interactions:

```json
{
  "prompt": "Now refactor that script to use pandas",
  "options": {
    "metadata": { "session_id": "sess_abc123" }
  }
}
```

## Getting Started

### Prerequisites

- Node.js >= 16 (22 recommended)
- An [Anthropic API key](https://console.anthropic.com/)
- (Optional) A running FastAPI backend for MCP tool integration

### Run Locally

```bash
cd claude-sidecar
npm install

export ANTHROPIC_API_KEY=sk-ant-...
export MY_AUTH_BEARER_TOKEN=your-backend-token

node server.js
# Server listening on http://localhost:8099
# WebSocket available at ws://localhost:8099/ws
```

### Run with Docker

```bash
docker build -t claude-sidecar ./claude-sidecar

docker run -d \
  --name claude-sidecar \
  -p 8099:8099 \
  -v ./storage:/storage \
  -e ANTHROPIC_API_KEY=sk-ant-... \
  -e MY_AUTH_BEARER_TOKEN=your-backend-token \
  -e BACKEND_BASE_URL=http://backend:8000 \
  claude-sidecar
```

### Health Check

```bash
curl http://localhost:8099/health
# {"status":"ok","storage":true}
```

## Configuration

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ANTHROPIC_API_KEY` | Yes | — | Anthropic API key for Claude Agent SDK |
| `MY_AUTH_BEARER_TOKEN` | Yes | — | Bearer token for backend API authentication |
| `BACKEND_BASE_URL` | No | `http://backend:8000` | FastAPI backend URL |
| `BACKEND_TIMEOUT_MS` | No | `120000` | HTTP client timeout (ms) |
| `LOG_LEVEL` | No | `info` | Winston log level (`debug`, `info`, `warn`, `error`) |

## Design Decisions

- **NDJSON over SSE** — simpler parsing, works natively with `fetch()` readable streams, and avoids SSE reconnection complexity
- **In-process MCP server** — eliminates network overhead for tool calls while maintaining the MCP protocol contract for extensibility
- **tini as init** — proper signal handling and zombie process reaping inside the container
- **acceptEdits permission mode** — auto-approves file operations for headless, unattended execution
- **Non-root container** — runs as `node` user with explicit directory ownership for security

## License

MIT
