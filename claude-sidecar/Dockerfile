# Claude Agent SDK Sidecar Container
# cannot be alpine because it needs proper shell
FROM node:22-bookworm-slim

# Set working directory
WORKDIR /app

# Install shell + CLIs the SDK tools expect
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ripgrep \
    fd-find \
    findutils \
    coreutils \
    git curl ca-certificates \
    tini \
  && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
  && rm -rf /var/lib/apt/lists/*

  # Ensure bash is the default shell for spawned Bash sessions
ENV SHELL=/bin/bash
ENV NODE_ENV=production

WORKDIR /app

RUN mkdir -p /storage /storage/logs /home/node/.claude \
 && chown -R node:node /app /storage /home/node/.claude

# Install Claude Agent SDK (programmatic library) and Claude Code CLI (interactive CLI)
# - @anthropic-ai/claude-agent-sdk: Node.js library used by server.js
# - @anthropic-ai/claude-code: CLI binary for testing/debugging (provides 'claude' command)
RUN npm install -g @anthropic-ai/claude-agent-sdk @anthropic-ai/claude-code

# Copy app manifest and install deps
COPY package*.json ./
RUN npm install
#RUN npm ci --omit=dev

# Cache buster - changes when commit changes, forcing rebuild
ARG COMMIT_SHA=unknown
RUN echo "Building from commit: ${COMMIT_SHA}"

# Copy server code and utils
COPY server.js ./
COPY websocket-server.js ./
COPY utils/ ./utils/
COPY mcp/ ./mcp/ 

# Drop privileges
USER node
ENV HOME=/home/node

# Expose port for HTTP API
EXPOSE 8099

# Set environment for Claude Agent SDK
ENV CLAUDE_CODE_HEADLESS=true
ENV CLAUDE_CODE_WORKING_DIR=/storage

# Start the HTTP API server
#CMD ["node", "server.js"]
ENTRYPOINT ["/usr/bin/tini","--"]
CMD ["node","server.js"]
