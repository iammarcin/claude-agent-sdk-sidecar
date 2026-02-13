// utils/stream-consumer.js

/**
 * Stream consumer module for handling backend responses
 *
 * Handles both streaming and non-streaming response consumption
 */

import logger, { logStreamEvent } from './logger.js';

/**
 * Consume a streaming response from the backend
 *
 * CRITICAL: This function MUST fully consume the stream before resolving.
 * Uses Node.js Readable stream API for undici response body.
 *
 * @param {Readable} body - Response body stream (Node.js Readable from undici)
 * @param {number} startTime - Start time for duration calculation
 * @returns {Promise<{success: boolean, text: string, metadata: Object}>}
 */
export async function consumeStreamingResponse(body, startTime) {
  // Log stream consumption start
  logStreamEvent('started', {
    operation: 'consumeStreamingResponse',
    message: 'Beginning to consume streaming response from backend'
  });

  let chunkCount = 0;
  let accumulatedText = '';
  let buffer = '';

  return new Promise((resolve, reject) => {
    // DEBUG: Log what type of object body is
    logger.debug('Stream object analysis', {
      component: 'stream-consumer',
      operation: 'consumeStreamingResponse',
      bodyType: typeof body,
      bodyConstructor: body?.constructor?.name,
      bodyPrototype: body?.__proto__?.constructor?.name,
      hasGetReader: typeof body?.getReader === 'function',
      hasOn: typeof body?.on === 'function',
      hasPipe: typeof body?.pipe === 'function',
      isReadable: body?.readable === true,
      isDestroyed: body?.destroyed === true,
      isWebStream: body?.[Symbol.asyncIterator] !== undefined,
      bodyKeys: Object.getOwnPropertyNames(body || {}),
      message: 'Analyzing what type of stream object undici returned'
    });

    logger.debug('Stream reader initialized', {
      component: 'stream-consumer',
      operation: 'consumeStreamingResponse',
      message: 'Setting up stream event handlers'
    });

    // Handle data chunks
    body.on('data', (chunk) => {
      try {
        chunkCount++;

        // Decode chunk (chunk is Buffer in Node.js streams)
        const chunkText = chunk.toString('utf8');
        buffer += chunkText;

        // Log chunk received (every chunk for debugging)
        logger.debug('Raw chunk received', {
          component: 'stream-consumer',
          operation: 'consumeStreamingResponse',
          chunkNumber: chunkCount,
          chunkSize: chunk.length,
          chunkTextLength: chunkText.length,
          bufferSize: buffer.length,
          buffer: buffer,
          chunkRaw: chunkText,  // EXACT raw chunk
        });

        // Process complete lines from buffer
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // Keep incomplete line in buffer

        for (const line of lines) {
          if (!line.trim()) continue;

          logger.debug('Processing line', {
            component: 'stream-consumer',
            operation: 'consumeStreamingResponse',
            lineLength: line.length,
            lineRaw: line,  // EXACT raw line
          });

          // Try parsing as NDJSON (direct JSON)
          try {
            const parsed = JSON.parse(line);

            logger.debug('Parsed JSON line', {
              component: 'stream-consumer',
              operation: 'consumeStreamingResponse',
              parsedKeys: Object.keys(parsed),
              parsedType: typeof parsed,
              hasChoices: !!parsed.choices,
              choicesLength: parsed.choices?.length,
              firstChoice: parsed.choices?.[0],
              delta: parsed.choices?.[0]?.delta,
              deltaContent: parsed.choices?.[0]?.delta?.content
            });

            // Extract text from various formats
            if (parsed.choices?.[0]?.delta?.content) {
              const content = parsed.choices[0].delta.content;
              accumulatedText += content;
              logger.debug('Extracted content from choices[0].delta.content', {
                component: 'stream-consumer',
                operation: 'consumeStreamingResponse',
                contentLength: content.length,
                contentPreview: content.substring(0, 50),
                accumulatedSoFar: accumulatedText.length
              });
            } else if (parsed.choices?.[0]?.message?.content) {
              const content = parsed.choices[0].message.content;
              accumulatedText += content;
              logger.debug('Extracted content from choices[0].message.content', {
                component: 'stream-consumer',
                operation: 'consumeStreamingResponse',
                contentLength: content.length,
                contentPreview: content.substring(0, 50),
                accumulatedSoFar: accumulatedText.length
              });
            } else if (typeof parsed.text === 'string') {
              const content = parsed.text;
              accumulatedText += content;
              logger.debug('Extracted content from text field', {
                component: 'stream-consumer',
                operation: 'consumeStreamingResponse',
                contentLength: content.length,
                contentPreview: content.substring(0, 50),
                accumulatedSoFar: accumulatedText.length
              });
            } else if (typeof parsed.content === 'string') {
              const content = parsed.content;
              accumulatedText += content;
              logger.debug('Extracted content from content field', {
                component: 'stream-consumer',
                operation: 'consumeStreamingResponse',
                contentLength: content.length,
                contentPreview: content.substring(0, 50),
                accumulatedSoFar: accumulatedText.length
              });
            } else {
              // Log what we found for debugging
              logger.warn('PARSED JSON but no text content found', {
                component: 'stream-consumer',
                operation: 'consumeStreamingResponse',
                parsedKeys: Object.keys(parsed),
                parsed
              });
            }
          } catch (e) {
            // Try SSE format: "data: {...}"
            if (line.startsWith('data: ')) {
              const jsonStr = line.substring(6);
              logger.debug('SSE format detected, parsing data portion', {
                component: 'stream-consumer',
                operation: 'consumeStreamingResponse',
                jsonStrLength: jsonStr.length,
                jsonStrPreview: jsonStr.substring(0, 100)
              });

              try {
                const parsed = JSON.parse(jsonStr);
                logger.debug('Parsed SSE JSON', {
                  component: 'stream-consumer',
                  operation: 'consumeStreamingResponse',
                  parsedKeys: Object.keys(parsed),
                  deltaContent: parsed.choices?.[0]?.delta?.content
                });

                if (parsed.choices?.[0]?.delta?.content) {
                  const content = parsed.choices[0].delta.content;
                  accumulatedText += content;
                  logger.debug('Extracted content from SSE', {
                    component: 'stream-consumer',
                    operation: 'consumeStreamingResponse',
                    contentLength: content.length,
                    contentPreview: content.substring(0, 50)
                  });
                } else if (parsed.text) {
                  const content = parsed.text;
                  accumulatedText += content;
                  logger.debug('Extracted content from SSE text', {
                    component: 'stream-consumer',
                    operation: 'consumeStreamingResponse',
                    contentLength: content.length,
                    contentPreview: content.substring(0, 50)
                  });
                }
              } catch (e2) {
                // Not valid JSON, might be plain text
                logger.warn('SSE data is not valid JSON', {
                  component: 'stream-consumer',
                  operation: 'consumeStreamingResponse',
                  jsonStr: jsonStr.substring(0, 200),
                  parseError: e2.message
                });
              }
            } else {
              // Plain text line - might be part of response
              logger.warn('PLAIN TEXT LINE (not JSON, not SSE)', {
                component: 'stream-consumer',
                operation: 'consumeStreamingResponse',
                lineRaw: line,
                lineLength: line.length
              });

              // If it's plain text, maybe it's the actual content?
              accumulatedText += line;
            }
          }
        }
      } catch (chunkError) {
        logger.error('Error processing chunk', {
          component: 'stream-consumer',
          operation: 'consumeStreamingResponse',
          chunkNumber: chunkCount,
          error: chunkError.message,
          chunkSize: chunk?.length
        });
      }
    });

    // Handle stream end
    body.on('end', () => {
      try {
        // Process any remaining buffer content
        if (buffer.trim()) {
          logger.debug('Processing remaining buffer', {
            component: 'stream-consumer',
            bufferLength: buffer.length,
            bufferPreview: buffer.substring(0, 100)
          });

          try {
            const parsed = JSON.parse(buffer);
            if (parsed.choices?.[0]?.message?.content) {
              accumulatedText += parsed.choices[0].message.content;
            } else if (parsed.text) {
              accumulatedText += parsed.text;
            } else {
              logger.debug('Final buffer parsed but no content found', {
                component: 'stream-consumer',
                parsedKeys: Object.keys(parsed)
              });
            }
          } catch (e) {
            // Ignore parse errors on final buffer
            logger.debug('Could not parse final buffer as JSON', {
              component: 'stream-consumer',
              bufferLength: buffer.length
            });
          }
        }

        // Stream loop has completed - ALL chunks received
        const duration = Date.now() - startTime;

        // Log stream consumption complete
        logStreamEvent('complete', {
          operation: 'consumeStreamingResponse',
          totalChunks: chunkCount,
          textLength: accumulatedText.length,
          duration,
          accumulatedTextPreview: accumulatedText.substring(0, 200),
          message: `Successfully consumed ${chunkCount} chunks, accumulated ${accumulatedText.length} characters`
        });

        // Return complete result
        resolve({
          success: true,
          text: accumulatedText,
          metadata: {
            chunks: chunkCount,
            duration_ms: duration,
            streaming: true
          }
        });

      } catch (endError) {
        logger.error('Error in stream end handler', {
          component: 'stream-consumer',
          operation: 'consumeStreamingResponse',
          error: endError.message,
          chunkCount,
          accumulatedLength: accumulatedText.length
        });
        reject(endError);
      }
    });

    // Handle stream errors
    body.on('error', (streamError) => {
      const duration = Date.now() - startTime;

      logger.error('Stream error occurred', {
        component: 'stream-consumer',
        operation: 'consumeStreamingResponse',
        chunkCount,
        accumulatedLength: accumulatedText.length,
        duration,
        error: streamError.message,
        errorName: streamError.name,
        errorStack: streamError.stack
      });

      reject(new Error(`Stream error: ${streamError.message}`));
    });
  });
}

/**
 * Consume a non-streaming response from the backend
 *
 * @param {ReadableStream} body - Response body stream
 * @param {number} startTime - Start time for duration calculation
 * @returns {Promise<{success: boolean, text: string, metadata: Object}>}
 */
export async function consumeNonStreamingResponse(body, startTime) {
  logger.info('Consuming non-streaming response', {
    component: 'backend-client',
    operation: 'consumeNonStreamingResponse'
  });

  try {
    const text = await body.text();
    const parsed = JSON.parse(text);

    let content = '';
    // Extract text from various response formats
    if (parsed.choices?.[0]?.message?.content) {
      content = parsed.choices[0].message.content;
    } else if (parsed.response) {
      content = parsed.response;
    } else if (parsed.text) {
      content = parsed.text;
    } else if (typeof parsed === 'string') {
      content = parsed;
    } else {
      logger.warn('Unknown response format', {
        component: 'backend-client',
        operation: 'consumeNonStreamingResponse',
        keys: Object.keys(parsed)
      });
      content = JSON.stringify(parsed);
    }

    const duration = Date.now() - startTime;

    logger.info('Non-streaming response complete', {
      component: 'backend-client',
      operation: 'consumeNonStreamingResponse',
      textLength: content.length,
      duration
    });

    return {
      success: true,
      text: content,
      metadata: {
        duration_ms: duration,
        streaming: false
      }
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Failed to consume non-streaming response', {
      component: 'backend-client',
      operation: 'consumeNonStreamingResponse',
      duration,
      error: error.message
    });

    return {
      success: false,
      error: `Failed to parse non-streaming response: ${error.message}`
    };
  }
}
