# Claude Agent SDK Sidecar Container

Minimal Docker container for hosting Claude Agent SDK with HTTP API access.

## Features

- **Minimal Alpine-based image** (~100MB)
- **Claude Agent SDK CLI** installed globally
- **HTTP API server** for integration with FastAPI backend
- **Persistent storage** mounted to `/storage` inside container
- **Streaming support** for real-time responses
- **File operations API** for persistent file management

## API Endpoints

### Health Check
```
GET /health
```
Returns container status and storage directory info.

### Execute Claude Agent Commands
```
POST /api/execute
{
  "command": "chat",
  "args": ["--help"],
  "workingDir": "/storage" // optional
}
```

### Stream Claude Agent Responses
```
POST /api/stream
{
  "prompt": "Hello, can you help me with...",
  "workingDir": "/storage" // optional
}
```
Returns streaming text response.

### File Operations
```
GET /api/files              # List files in storage
GET /api/files/path/to/file # Read file content
PUT /api/files/path/to/file # Create/update file
{
  "content": "file content here"
}
```

## Environment Variables

- `ANTHROPIC_API_KEY` - Required for Claude Agent
- `CLAUDE_CODE_HEADLESS=true` - Enables headless mode
- `CLAUDE_CODE_WORKING_DIR=/storage` - Sets working directory

## Volume Mounts

- `./storage-claude-code:/storage` - Persistent file storage

## Memory Usage

- Limit: 512MB (configurable in docker-compose)
- Typical usage: ~150-200MB

## Integration with FastAPI

Example FastAPI code to communicate with the sidecar:

```python
import httpx
from fastapi import WebSocket

async def stream_claude_response(websocket: WebSocket, prompt: str):
    async with httpx.AsyncClient() as client:
        async with client.stream('POST',
            'http://claude-sidecar:8099/api/stream',
            json={'prompt': prompt}
        ) as response:
            async for chunk in response.aiter_text():
                await websocket.send_text(chunk)
```

## Building and Running

The container is automatically built when using docker-compose:

```bash
# Start with your existing setup
./startDocker.sh

# Or build manually
docker build -t claude-sidecar ./claude-sidecar
```

## Security

- Container runs in isolated environment
- API keys only accessible within container
- No external ports exposed except HTTP API (8099)
- File operations restricted to `/storage` directory
