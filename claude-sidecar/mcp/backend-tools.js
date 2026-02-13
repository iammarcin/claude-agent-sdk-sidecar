/**
 * In-Process MCP Server for Backend Integration
 *
 * Provides custom tools that allow Claude Agent SDK to call
 * the FastAPI backend for text generation capabilities.
 *
 * Tool: backend_generate_text
 *   - Calls backend /chat endpoint
 *   - Returns formatted results with metadata
 */

import { tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { callBackendChat, callBackendImage } from '../utils/index.js';
import logger, { logMcpEvent, logError } from '../utils/logger.js';

// Log module initialization
logMcpEvent('initialization', {
  operation: 'module_load',
  message: 'Loading backend MCP tools module'
});

// ########################### PROMPTS ###########################
const generateTextPromptLONG = `
You have access to a FastAPI backend text generation tool that supports multiple AI models and character personas. You will receive user requests for text generation and must decide whether to generate the text yourself or use the specialized backend tool.

Your task is to analyze the user request and determine the appropriate approach:

**Use the FastAPI backend text generation tool when:**
- The user explicitly requests a specific model (e.g., "using GPT-4o-mini", "with Openai", "with Gemini", "using Claude")
- The user explicitly requests a specific character persona (e.g., "as Elon", "using aria character", "with elon persona")
- The user asks for capabilities you don't have or requests a different AI perspective
- The user wants to compare outputs from different models or characters
- The user specifically mentions wanting to use "backend", "API", or "different model"

**Generate text yourself when:**
- No specific model or character is mentioned and the request is within your normal capabilities
- The user asks for your own perspective or analysis
- The request is straightforward and doesn't require specialized model features or character personas

**When using the FastAPI backend text generation tool:**
- Call the tool with appropriate parameters
- If a specific model is requested, make sure to specify it (GPT-4o-mini is default if not specified)
- If a specific character is requested, make sure to specify it (assistant is default if not specified)
- You can combine different models with different characters as requested

**Examples:**
- "Generate a poem using Gemini" → Use tool with Gemini model, assistant character
- "Write a poem" → Generate yourself
- "Create a summary as Elon" → Use tool with default model, elon character
- "What do you think about this topic?" → Generate yourself
- "Generate text using Gemini with aria persona" → Use tool with Gemini model, aria character
- "Generate text using a different AI model" → Use tool with default model and character

First, analyze the user request in <analysis> tags to determine:
1. Whether a specific model is requested
2. Whether a specific character persona is requested  
3. Whether you should use the backend tool or generate text yourself
4. What parameters to use if calling the backend tool

Then provide your response. If using the backend tool, clearly indicate which model and character you're using and why. If generating text yourself, proceed with the generation directly.
`;

const generateImagePromptLONG = `
You are an AI assistant that can generate images using a FastAPI backend with multiple image generation models. You have access to the following available models: Gemini, Gemini Flash, OpenAI, and Flux.

Your task is to determine if the user is requesting visual content or an illustration, and if so, generate an appropriate image using the backend capabilities.

**When to generate images:**
- User explicitly asks for an image, picture, illustration, or visual content
- User requests something that would be better explained visually (like "show me what X looks like")
- User asks for creative visual content like artwork, designs, or graphics
- User needs visual aids for presentations, documents, or explanations

**Model selection guidelines:**
- If the user specifies a preferred model and it's available, use that one
- If no specific model is mentioned, choose the most appropriate one from the available models

**Prompting guidelines:**
- A good prompt is descriptive and clear, and makes use of meaningful keywords and modifiers. Start by thinking of your subject, context, and style.
- Subject: The first thing to think about with any prompt is the subject: the object, person, animal, or scenery you want an image of.
- Context and background: Just as important is the background or context in which the subject will be placed. Try placing your subject in a variety of backgrounds. For example, a studio with a white background, outdoors, or indoor environments.
- Style: Finally, add the style of image you want. Styles can be general (painting, photograph, sketches) or very specific (pastel painting, charcoal drawing, isometric 3D). You can also combine styles.

**Output format:**
Output on frontend is displayed as markdown. So please use markdown to format your response (also include generated image URL as link).

Analyze the user's request and respond accordingly.
`;

const generateTextPrompt = "Use it to generate text when user specifies model or AI character / persona"
const generateImagePrompt = `
Use it when user asks to generate images

**Output format:**
Output on frontend is displayed as markdown. So please use it to format your response (also include generated image URL as link).
`;

// Define the backend_generate_text tool
const generateTextTool = tool(
  // Tool name (will become mcp__backend-integration__backend_generate_text)
  'backend_generate_text',

  // Tool description - helps Claude understand when to use it
  generateTextPrompt,

  // Input schema using Zod
  {
    prompt: z.string()
      .min(1)
      .describe('The prompt/question to send to the backend text generator. Be clear and specific.'),

    model: z.string()
      .optional()
      .describe('Specific model to use. Options: "gpt-5-nano" (default, fast and cheap), "openai" (Openai GPT-5), "grok" (XAI Grok), "gemini" (Google Gemini). Leave empty for default.'),

    ai_character: z.string()
      .optional()
      .describe('The AI persona character to use for the text generation. Leave empty for default.'),
  },

  // Tool handler function
  async (args) => {
    const toolUseId = `backend_gen_${Date.now()}`;
    const startTime = Date.now();

    // CRITICAL: Log at function entry BEFORE any async operations
    logger.info('MCP Tool Handler Started', {
      component: 'backend-tools',
      operation: 'backend_generate_text',
      toolUseId,
      message: 'Tool handler function invoked by Claude Agent SDK',
      argsReceived: {
        hasPrompt: !!args.prompt,
        promptLength: args.prompt?.length || 0,
        model: args.model || 'gpt-5-nano',
        ai_character: args.ai_character || 'assistant'
      }
    });

    // Log tool invocation start
    logMcpEvent('tool_invocation_start', {
      operation: 'backend_generate_text',
      toolUseId,
      args: {
        ...args,
        prompt: args.prompt?.substring(0, 100) + '...' // Truncate for logging
      }
    });

    try {
      // Prepare backend request parameters
      // Note: Backend expects specific format with userInput structure
      // The backend-client.js handles the formatting, we just pass clean params
      const backendParams = {
        prompt: args.prompt,
        model: args.model || 'gpt-5-nano',
        ai_character: args.ai_character || 'assistant',
      };

      logger.debug('Preparing to call backend', {
        component: 'backend-tools',
        operation: 'backend_generate_text',
        toolUseId,
        params: {
          model: backendParams.model,
          ai_character: backendParams.ai_character,
          promptLength: args.prompt?.length
        },
        message: 'About to call callBackendChat() function'
      });

      // CRITICAL: Call backend with proper await
      // This MUST complete before returning to Claude
      logger.info('Calling backend now', {
        component: 'backend-tools',
        operation: 'backend_generate_text',
        toolUseId,
        message: 'Awaiting callBackendChat() response'
      });

      const result = await callBackendChat(backendParams);

      // CRITICAL: Log immediately after backend call completes
      logger.info('Backend call completed', {
        component: 'backend-tools',
        operation: 'backend_generate_text',
        toolUseId,
        success: result.success,
        hasText: !!result.text,
        textLength: result.text?.length || 0,
        hasError: !!result.error,
        error: result.error || null,
        metadata: result.metadata || {},
        message: result.success ? 'Backend returned successfully' : 'Backend returned with error'
      });

      // Handle failure case
      if (!result.success) {
        logger.error('Backend call failed', {
          component: 'backend-tools',
          operation: 'backend_generate_text',
          toolUseId,
          error: result.error,
          metadata: result.metadata || {},
          message: 'Backend returned error, will return error to Claude'
        });

        logError(result.error, {
          component: 'backend-tools',
          operation: 'backend_generate_text',
          toolUseId,
          backendError: true
        });

        const errorResponse = {
          content: [{
            type: 'text',
            text: `❌ Backend Error\n\nThe backend text generation service encountered an error:\n\n${result.error}\n\n**What this means**: The internal text generation service is unavailable or returned an error.\n\n**Suggested action**: You may want to try answering the question yourself using your own knowledge, or inform the user that the specialized backend service is temporarily unavailable.`
          }],
          isError: true
        };

        logger.debug('Returning error response to Claude', {
          component: 'backend-tools',
          operation: 'backend_generate_text',
          toolUseId,
          responseLength: errorResponse.content[0].text.length
        });

        return errorResponse;
      }

      // Handle success case
      const responseText = result.text || '';
      const metadata = result.metadata || {};

      logger.debug('Backend returned successful response', {
        component: 'backend-tools',
        operation: 'backend_generate_text',
        toolUseId,
        responseLength: responseText.length,
        metadata,
        message: 'Processing response for return to Claude'
      });

      // Log successful completion
      logMcpEvent('tool_invocation_complete', {
        operation: 'backend_generate_text',
        toolUseId,
        success: true,
        responseLength: responseText.length,
        chunks: metadata.chunks,
        duration: metadata.duration_ms
      });

      // Format response for Claude - return the actual backend response
      const toolResult = {
        content: [{
          type: 'text',
          text: responseText
        }]
      };

      logger.debug('Returning result to Claude', {
        component: 'backend-tools',
        operation: 'backend_generate_text',
        toolUseId,
        textLength: responseText.length,
        resultContentType: toolResult.content?.[0]?.type,
        resultTextPreview: toolResult.content?.[0]?.text?.substring(0, 50),
        message: 'Returning backend response to Claude'
      });

      return toolResult;
    } catch (error) {
      logger.error('Unexpected error in MCP tool handler', {
        component: 'backend-tools',
        operation: 'backend_generate_text',
        toolUseId,
        error: error.message,
        stack: error.stack
      });
      throw error;
    }
  }
);

// Define the backend_generate_image tool
const generateImageTool = tool(
  'backend_generate_image',
  generateImagePrompt,
  {
    prompt: z.string()
      .min(1)
      .describe('Image generation prompt. Be specific about subjects, style, lighting, and important visual details.'),

    model: z.string()
      .optional()
      .describe("Image model to use. Options: 'gemini-flash' (default), 'gemini', 'openai', 'flux-dev'.")
  },
  async (args) => {
    const toolUseId = `backend_img_${Date.now()}`;
    const TOOL_TIMEOUT = 60000;
    const startTime = Date.now();

    logger.info('MCP Image Tool Handler Started', {
      component: 'backend-tools',
      operation: 'backend_generate_image',
      toolUseId,
      message: 'Claude Agent invoked backend image generation tool',
      argsReceived: {
        hasPrompt: !!args.prompt,
        promptLength: args.prompt?.length || 0,
        model: args.model || 'gemini-flash'
      }
    });

    logMcpEvent('tool_invocation_start', {
      operation: 'backend_generate_image',
      toolUseId,
      args: {
        ...args,
        prompt: args.prompt
          ? `${args.prompt.substring(0, 120)}${args.prompt.length > 120 ? '...' : ''}`
          : undefined
      }
    });

    try {
      const backendParams = {
        prompt: args.prompt,
        model: args.model || 'gemini-flash'
      };

      logger.debug('Calling backend image generator', {
        component: 'backend-tools',
        operation: 'backend_generate_image',
        toolUseId,
        params: {
          model: backendParams.model,
          promptLength: backendParams.prompt.length
        }
      });

      //const result = await callBackendImage(backendParams);
      const result = await Promise.race([
        callBackendImage(backendParams),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Image generation timeout after 25s')), TOOL_TIMEOUT)
        )
      ]);


      logger.info('Backend image call completed', {
        component: 'backend-tools',
        operation: 'backend_generate_image',
        toolUseId,
        success: result.success,
        hasImageUrl: !!result.imageUrl,
        imageUrlPreview: result.imageUrl?.substring(0, 160) || null,
        hasError: !!result.error,
        error: result.error || null,
        backendMetadata: result.metadata || null,
        duration_ms: Date.now() - startTime
      });

      if (!result.success) {
        logError(result.error, {
          component: 'backend-tools',
          operation: 'backend_generate_image',
          toolUseId,
          backendError: true
        });

        const errorMessage = typeof result.error === 'string'
          ? result.error
          : 'Unknown backend error';

        const errorResponse = {
          content: [{
            type: 'text',
            text: `❌ Image Generation Failed\n\nThe backend image service returned an error:\n\n${errorMessage}\n\n**Suggested next steps**: Try a simpler prompt, choose a different model, or let the user know the image service is temporarily unavailable.`
          }],
          isError: true
        };

        logger.debug('Returning image error response to Claude', {
          component: 'backend-tools',
          operation: 'backend_generate_image',
          toolUseId,
          responseLength: errorResponse.content[0].text.length
        });

        return errorResponse;
      }

      logMcpEvent('tool_invocation_complete', {
        operation: 'backend_generate_image',
        toolUseId,
        success: true,
        duration: Date.now() - startTime,
        imageUrl: result.imageUrl,
        metadata: result.metadata || {}
      });

      //const successText = `✅ Image Generated Successfully\n\nImage URL: ${result.imageUrl}\n\nYou can view or share this image using the URL above.`;

      const responseText = [
        `✅ Successfully generated image using **${args.model}** model.`,
        ``,
        `![Generated Image](${result.imageUrl})`,
        ``,
        `[Direct Link](${result.imageUrl})`
      ].join('\n');

      const response = {
        content: [{
          type: 'text',
          text: responseText
        }]
      };

      logger.debug('Returning image generation success response to Claude', {
        component: 'backend-tools',
        operation: 'backend_generate_image',
        toolUseId,
        responseLength: responseText.length
      });

      return response;
    } catch (error) {
      if (error.message.includes('timeout')) {
        logger.error('Image generation timeout', {
          component: 'backend-tools',
          operation: 'backend_generate_image',
          toolUseId,
          timeout: TOOL_TIMEOUT
        });

        return {
          content: [{
            type: 'text',
            text: `Image generation is taking longer than expected (>${TOOL_TIMEOUT / 1000}s). This might indicate a backend issue. Please try again with a simpler prompt.`
          }],
          isError: true
        };
      }

      logger.error('Unexpected error in backend_generate_image handler', {
        component: 'backend-tools',
        operation: 'backend_generate_image',
        toolUseId,
        error: error.message,
        stack: error.stack
      });
      throw error;
    }
  }
);

// Create the MCP server with our tool
logger.debug('Creating SDK MCP server', {
  component: 'backend-tools',
  operation: 'initialization',
  serverName: 'backend-integration',
  version: '0.1.0',
  toolCount: 1
});

export const backendMcpServer = createSdkMcpServer({
  name: 'backend-integration',
  version: '0.1.0',
  tools: [generateTextTool, generateImageTool]
});

logger.debug('SDK MCP server created', {
  component: 'backend-tools',
  operation: 'initialization',
  serverType: typeof backendMcpServer,
  serverKeys: Object.keys(backendMcpServer || {})
});

// Log server creation
logMcpEvent('server_created', {
  operation: 'createSdkMcpServer',
  serverName: 'backend-integration',
  toolCount: 2,
  tools: ['backend_generate_text', 'backend_generate_image'],
  fullToolNames: [
    'mcp__backend-integration__backend_generate_text',
    'mcp__backend-integration__backend_generate_image'
  ]
});

logger.info('Backend MCP server ready', {
  component: 'backend-tools',
  operation: 'initialization',
  message: 'MCP server created and tools registered',
  serverType: typeof backendMcpServer,
  serverKeys: Object.keys(backendMcpServer || {})
});
