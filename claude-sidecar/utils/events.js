// utils/events.js

/**
 * Stream event handlers for the Claude sidecar server.
 * Maintains functions that interpret Claude Agent streaming events and emit structured NDJSON payloads to the HTTP response.
 */
import logger from './logger.js';

function withRequestId(payload, requestId) {
  if (!requestId) {
    return payload;
  }
  return { ...payload, request_id: requestId };
}

/**
 * Processes raw stream events from Claude Agent, updating aggregate context and forwarding deltas to the client.
 * @param {Record<string, unknown>} event - Event payload emitted by the Claude SDK.
 * @param {import('http').ServerResponse} res - Outgoing HTTP response stream.
 * @param {ReturnType<import('./streaming.js').createStreamContext>} context - Mutable stream tracking object.
 */
export function handleStreamEvent(event, emit, context, requestId) {
  if (!event || !context || typeof emit !== 'function') {
    return;
  }

  const { blocks } = context;

  // Log tool result events
  if (event.type === 'user' && event.message?.content) {
    const toolResults = event.message.content.filter(item => item.type === 'tool_result');
    if (toolResults.length > 0) {
      toolResults.forEach(toolResult => {
        console.log("Event: ", JSON.stringify(event, null, 2));
        logger.info("📥 Tool result event for human:", {
          type: event.type,
          tool_use_id: toolResult.tool_use_id,
          content: toolResult.content,
          is_error: toolResult.is_error,
          session_id: event.session_id
        });
      });
    }
  }

  if (event.type === 'error') {
    logger.error('Stream error event received', {
      component: 'stream-events',
      operation: 'handleStreamEvent',
      error: event.error?.message || 'Unknown error',
      eventType: event.type
    });
    emit(withRequestId({
      type: 'error',
      message: event.error?.message || 'Unknown error',
    }, requestId), 'error event');
    return;
  }

  if (event.type === 'content_block_start') {
    blocks.set(event.index, {
      type: event.content_block?.type,
      id: event.content_block?.id,
      name: event.content_block?.name,
      content: '',
      jsonFragments: [],
    });
    return;
  }

  if (event.type === 'content_block_delta') {
    const block = blocks.get(event.index);
    if (!block) {
      return;
    }

    if (event.delta?.type === 'text_delta' && event.delta.text) {
      const previousContent = block.content || '';
      const deltaText = event.delta.text;
      let updatedContent;

      if (previousContent && deltaText.startsWith(previousContent)) {
        updatedContent = deltaText;
      } else {
        updatedContent = previousContent + deltaText;
      }

      const newSegment = updatedContent.slice(previousContent.length);
      block.content = updatedContent;

      if (newSegment) {
        context.aggregatedText += newSegment;
        emit(withRequestId({
          type: 'delta',
          subtype: 'text',
          text: newSegment,
        }, requestId), 'text delta');
      }
    } else if ((block.type === 'thinking' || event.delta?.type === 'thinking_delta') && (event.delta?.thinking || event.delta?.text)) {
      const chunk = event.delta.thinking || event.delta.text;
      const previousContent = block.content || '';
      let updatedContent;
      logger.info('!!!!!!!!!!!!!!!!!!!!!!!! Reasoning delta received')

      if (previousContent && chunk.startsWith(previousContent)) {
        updatedContent = chunk;
      } else {
        updatedContent = previousContent + chunk;
      }

      const newSegment = updatedContent.slice(previousContent.length);
      block.content = updatedContent;

      if (newSegment) {
        context.aggregatedReasoning += newSegment;
        emit(withRequestId({
          type: 'delta',
          subtype: 'reasoning',
          text: newSegment,
        }, requestId), 'reasoning delta');
      }
    } else if (event.delta?.type === 'input_json_delta') {
      block.jsonFragments.push(event.delta.partial_json || '');
    }
    return;
  }

  if (event.type === 'content_block_stop') {
    const block = blocks.get(event.index);
    if (!block) {
      return;
    }

    if (block.type === 'tool_use') {
      // Human-readable event logging
      console.log("Event: ", JSON.stringify(event, null, 2));
      console.log("🎯 Tool use event for human:", {
        type: event.type,
        index: event.index,
        tool_name: block.name,
        tool_id: block.id,
        content_json: (() => {
          try {
            const parsed = JSON.parse(event.full_event || '{}');
            return parsed.message?.content || 'N/A';
          } catch (e) {
            return 'Failed to parse content';
          }
        })()
      });

      let toolInput = null;
      try {
        const jsonBody = block.jsonFragments.join('');
        toolInput = jsonBody ? JSON.parse(jsonBody) : {};
      } catch (err) {
        logger.error('Failed to parse tool input JSON', {
          component: 'stream-events',
          operation: 'handleStreamEvent',
          error: err.message,
          jsonFragments: block.jsonFragments.join(''),
          fragmentCount: block.jsonFragments.length
        });
      }

      // Generate user-friendly final message based on tool type
      const generateFinalMessage = (toolName, toolInput) => {
        const name = toolName.toLowerCase();
        if (name === 'bash') {
          return `Tool bash executed command: "${toolInput?.command || 'N/A'}. "`;
        } else if (name === 'write') {
          return `Tool write editing file: ${toolInput?.file_path || 'N/A'}. `;
        } else if (name === 'websearch') {
          return `Tool websearch executed query: "${toolInput?.query || 'N/A'}. "`;
        } else {
          // Lets shorten this to media_generator
          if (toolName === 'mcp__backend-integration__backend_generate_image' || toolName === 'mcp__backend-integration__backend_generate_text') {
            return `Tool media_generator executed. `;
          }
          return `Tool ${toolName} executed. `;
        }
      };

      const payload = {
        type: 'claude_tool_use',
        tool_name: block.name,
        tool_id: block.id,
        input: toolInput,
        claude_tool_use_message: generateFinalMessage(block.name, toolInput),
      };
      context.toolUses.push(payload);
      emit(withRequestId(payload, requestId), 'tool_use');
    }

    blocks.delete(event.index);
    return;
  }

  if (event.type === 'message_delta') {
    return;
  }
}

/**
 * Updates aggregate context when a full assistant message arrives.
 * Current implementation only tracks IDs/roles because deltas handle the emitted content.
 * @param {Record<string, unknown>} message - Assistant message received from the stream.
 * @param {import('http').ServerResponse} res - Outgoing HTTP response stream (unused but retained for symmetry).
 * @param {ReturnType<import('./streaming.js').createStreamContext>} context - Mutable stream tracking object.
 */
export function flushAssistantContent(message, context) {
  if (!message) {
    return;
  }

  const { content, id, role } = message;
  if (id) {
    context.currentMessageId = id;
  }
  if (role) {
    context.currentMessageRole = role;
  }

  if (!Array.isArray(content)) {
    return;
  }

}

/**
 * Emits a structured result summary once the Claude Agent stream finishes.
 * @param {Record<string, unknown>} message - Final result payload from the Claude SDK.
 * @param {import('http').ServerResponse} res - Outgoing HTTP response stream.
 * @param {ReturnType<import('./streaming.js').createStreamContext>} context - Mutable stream tracking object.
 */
export function handleResultMessage(message, emit, context, requestId) {
  if (!message) {
    return;
  }

  const totalCostUsd = message.total_cost_usd ?? null;
  const costCents = typeof totalCostUsd === 'number'
    ? Math.round(totalCostUsd * 100)
    : null;
  const roundedCost = costCents !== null ? costCents / 100 : null;

  const payload = {
    type: 'claude_code_final_result',
    subtype: message.subtype,
    session_id: message.session_id,
    duration_ms: message.duration_ms,
    duration_api_ms: message.duration_api_ms,
    num_turns: message.num_turns,
    cost_usd: totalCostUsd,
    cost_rounded_usd: roundedCost,
    cost_cents: costCents,
    usage: message.usage,
    aggregated_text: context?.aggregatedText || '',
    aggregated_reasoning: context?.aggregatedReasoning || '',
    tool_uses: context?.toolUses || [],
  };

  emit(withRequestId(payload, requestId), 'result message');
}
