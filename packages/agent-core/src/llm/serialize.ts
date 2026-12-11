/**
 * Serialize a harness `GenerateOptions` into the OpenAI-compatible wire
 * request. Text-only: image blocks are dropped (MailMinder agents work on
 * message text), reasoning blocks are dropped (they are not replayable on
 * OpenAI-compatible endpoints), tool results become `role: 'tool'` messages.
 *
 * @module @mailminder/agent-core/llm/serialize
 */

import type { ContentBlock, GenerateOptions, Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import type { WireMessage, WireRequest, WireTool } from './wire.ts'

/** Extract the model-visible text of one content block, if any. */
function blockText(block: ContentBlock): string | undefined {
  switch (block.type) {
    case 'text':
      return block.text
    case 'tool-result':
      return block.content.map(blockText).filter(part => part !== undefined).join('\n')
    default:
      return undefined
  }
}

/**
 * One user message: tool results first, then the user's text. The OpenAI
 * wire requires every `role: 'tool'` message to immediately follow the
 * assistant message that carries the matching tool_calls — so when a user
 * message bundles a reply with pending tool results, the tool messages must
 * be emitted before the user text, not after it.
 */
function serializeUserMessage(message: Message): WireMessage[] {
  const out: WireMessage[] = []
  for (const block of message.content) {
    if (block.type !== 'tool-result') continue
    const resultText = blockText(block) ?? ''
    out.push({
      role: 'tool',
      tool_call_id: String(block.toolCallId),
      content: block.isError ? `Error: ${resultText}` : resultText,
    })
  }
  const text = message.content
    .filter(block => block.type === 'text')
    .map(block => (block.type === 'text' ? block.text : ''))
    .join('')
  if (text.length > 0) out.push({ role: 'user', content: text })
  // A completely empty user message still has to reach the wire.
  if (out.length === 0) out.push({ role: 'user', content: '' })
  return out
}

/** One assistant message: text or null content plus any tool calls. */
function serializeAssistantMessage(message: Message): WireMessage {
  const text = message.content
    .filter(block => block.type === 'text')
    .map(block => (block.type === 'text' ? block.text : ''))
    .join('')
  const toolCalls = message.content
    .filter(block => block.type === 'tool-call')
    .map(block => {
      if (block.type !== 'tool-call') throw new Error('unreachable')
      return {
        id: String(block.id),
        type: 'function' as const,
        function: { name: block.name, arguments: block.arguments },
      }
    })
  const hasText = text.length > 0
  return {
    role: 'assistant',
    content: hasText ? text : (toolCalls.length > 0 ? '' : null),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  }
}

function serializeMessage(message: Message): WireMessage[] {
  switch (message.role) {
    case 'system':
      return [{ role: 'system', content: message.content.map(blockText).filter(t => t !== undefined).join('') }]
    case 'user':
      return serializeUserMessage(message)
    case 'assistant':
      return [serializeAssistantMessage(message)]
  }
}

/** Map a tool schema to the wire `tools` entry. */
function wireTool(tool: ToolSchema): WireTool {
  return { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }
}

/**
 * Build the `POST /chat/completions` body for one generation.
 * @param options - fully assembled harness request.
 * @returns the wire request.
 */
export function serializeRequest(options: GenerateOptions): WireRequest {
  const messages: WireMessage[] = []
  if (options.system !== undefined && options.system.length > 0) {
    messages.push({ role: 'system', content: options.system })
  }
  for (const message of options.messages) {
    messages.push(...serializeMessage(message))
  }
  return {
    model: options.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(options.tools !== undefined && options.tools.length > 0 ? { tools: options.tools.map(wireTool) } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
    ...(options.stop !== undefined && options.stop.length > 0 ? { stop: options.stop } : {}),
  }
}
