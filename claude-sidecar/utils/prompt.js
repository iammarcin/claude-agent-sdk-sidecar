// utils/prompt.js

/**
 * Prompt transformation utilities for the Claude sidecar server.
 * Converts inbound frontend payloads into the stream format expected by the Claude Agent SDK and exposes a helper to create the Claude Agent stream.
 */
import { query } from '@anthropic-ai/claude-agent-sdk';
import logger from './logger.js';

/**
 * Normalizes frontend prompt payloads into Claude Agent content blocks.
 * @param {string | Array<Record<string, unknown>>} frontendPrompt - Prompt data coming from the HTTP API.
 * @returns {Array<Record<string, unknown>>} Array of content entries compatible with the Claude Agent SDK.
 * @throws {Error} When the prompt format is neither a string nor an array.
 */
function transformToStreamingFormat(frontendPrompt) {
  logger.debug('Transforming prompt to streaming format', {
    component: 'prompt-utils',
    operation: 'transformToStreamingFormat',
    promptType: typeof frontendPrompt,
    promptLength: typeof frontendPrompt === 'string' ? frontendPrompt.length : frontendPrompt?.length
  });

  if (typeof frontendPrompt === 'string') {
    const result = [{
      type: 'text',
      text: frontendPrompt,
    }];
    logger.debug('Transformed string prompt', {
      component: 'prompt-utils',
      operation: 'transformToStreamingFormat',
      resultType: 'string',
      contentLength: frontendPrompt.length
    });
    return result;
  }

  if (!Array.isArray(frontendPrompt)) {
    logger.error('Invalid prompt format - not array or string', {
      component: 'prompt-utils',
      operation: 'transformToStreamingFormat',
      promptType: typeof frontendPrompt,
      error: 'Expected string or array'
    });
    throw new Error('Invalid prompt format: expected array or string');
  }

  if (frontendPrompt.length === 0) {
    logger.warn('Empty prompt array provided', {
      component: 'prompt-utils',
      operation: 'transformToStreamingFormat'
    });
    return [{
      type: 'text',
      text: '',
    }];
  }

  const claudeContent = [];

  for (const item of frontendPrompt) {
    if (!item || typeof item !== 'object') {
      logger.warn('Skipping invalid item in prompt array', {
        component: 'prompt-utils',
        operation: 'transformToStreamingFormat',
        itemType: typeof item,
        itemValue: item
      });
      continue;
    }

    if (item.type === 'text') {
      claudeContent.push({
        type: 'text',
        text: item.text || '',
      });
    } else if (item.type === 'image_url') {
      if (item.image_url && item.image_url.url) {
        claudeContent.push({
          type: 'image',
          source: {
            type: 'url',
            url: item.image_url.url,
          },
        });
        logger.debug('Added image URL to content', {
          component: 'prompt-utils',
          operation: 'transformToStreamingFormat',
          imageUrl: item.image_url.url
        });
      } else {
        logger.warn('Invalid image_url format', {
          component: 'prompt-utils',
          operation: 'transformToStreamingFormat',
          item: item
        });
      }
    } else if (item.type === 'file_url') {
      if (item.file_url && item.file_url.url) {
        claudeContent.push({
          type: 'document',
          source: {
            type: 'url',
            url: item.file_url.url,
          },
        });
        logger.debug('Added file URL to content', {
          component: 'prompt-utils',
          operation: 'transformToStreamingFormat',
          fileUrl: item.file_url.url
        });
      } else {
        logger.warn('Invalid file_url format', {
          component: 'prompt-utils',
          operation: 'transformToStreamingFormat',
          item: item
        });
      }
    } else {
      logger.warn('Unknown item type in prompt array', {
        component: 'prompt-utils',
        operation: 'transformToStreamingFormat',
        itemType: item.type,
        item: item
      });
    }
  }

  if (claudeContent.length === 0) {
    logger.warn('No valid content found, adding empty text', {
      component: 'prompt-utils',
      operation: 'transformToStreamingFormat'
    });
    claudeContent.push({
      type: 'text',
      text: '',
    });
  }

  logger.debug('Prompt transformation completed', {
    component: 'prompt-utils',
    operation: 'transformToStreamingFormat',
    contentBlocks: claudeContent.length,
    contentTypes: claudeContent.map(block => block.type)
  });
  return claudeContent;
}

/**
 * Async generator that maintains an open stream for MCP tool interactions
 * @param {string | Array<Record<string, unknown>>} prompt - Frontend prompt payload.
 * @param {AbortSignal} [abortSignal] - Optional abort signal to control generator lifecycle.
 * @returns {AsyncGenerator<Record<string, unknown>>} Generator producing the first Claude-compatible message.
 */
async function* createStreamingInput(prompt, abortSignal) {
  const claudeContent = transformToStreamingFormat(prompt);

  const message = {
    type: 'user',
    message: {
      role: 'user',
      content: claudeContent,
    },
  };

  console.log('!!!!!!!!!!! message', JSON.stringify(message));
  yield message;

  // CRITICAL: Keep the generator alive for MCP tool handling
  // The Claude Agent SDK will handle tool execution and results internally
  // This generator should only complete when explicitly aborted
  while (!abortSignal?.aborted) {
    // This keeps the generator alive but doesn't yield anything
    // The SDK handles tool results internally
    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  logger.debug('Streaming input generator completed', {
    component: 'prompt-utils',
    operation: 'createStreamingInput',
    reason: 'abort signal received'
  });
}

/**
 * Creates a Claude Agent SDK stream from the provided prompt and options.
 * @param {string | Array<Record<string, unknown>>} prompt - Raw frontend prompt payload.
 * @param {Record<string, unknown>} options - Options forwarded to the Claude Agent query call.
 * @param {AbortSignal} [abortSignal] - Optional abort signal for controlling the streaming input generator.
 * @returns {AsyncIterable<Record<string, unknown>>} Claude Agent message stream.
 */
function createClaudeStream(prompt, options, abortSignal) {
  return query({
    prompt: createStreamingInput(prompt, abortSignal),
    options,
  });
}

export { transformToStreamingFormat, createStreamingInput, createClaudeStream };

