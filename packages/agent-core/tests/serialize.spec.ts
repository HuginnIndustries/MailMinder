import { describe, expect, it } from 'vitest'
import {
  MessageId,
  ToolCallId,
  createAssistantMessage,
  createUserMessage,
  createToolResultMessage,
  type GenerateOptions,
} from '@deepseek-ai/dsh-llm'
import { serializeRequest } from '../src/llm/serialize.ts'

function options(partial: Partial<GenerateOptions>): GenerateOptions {
  return {
    provider: 'mock',
    model: 'mock-model',
    messages: [],
    ...partial,
  }
}

describe('serializeRequest', () => {
  it('maps the system slot and a plain user message', () => {
    const request = serializeRequest(options({
      system: 'You are MailMinder.',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
    }))
    expect(request.messages).toEqual([
      { role: 'system', content: 'You are MailMinder.' },
      { role: 'user', content: 'hi' },
    ])
    expect(request.stream).toBe(true)
    expect(request.stream_options).toEqual({ include_usage: true })
    expect(request.tools).toBeUndefined()
  })

  it('joins multiple text blocks in one user message', () => {
    const request = serializeRequest(options({
      messages: [createUserMessage({
        content: [
          { type: 'text', text: 'a' },
          { type: 'text', text: 'b' },
        ],
        source: { kind: 'user' },
      })],
    }))
    expect(request.messages).toEqual([{ role: 'user', content: 'ab' }])
  })

  it('serializes an assistant tool-call turn with null content', () => {
    const request = serializeRequest(options({
      messages: [createAssistantMessage({
        content: [{
          type: 'tool-call',
          id: ToolCallId('call_1'),
          name: 'list_emails',
          arguments: '{"limit":2}',
        }],
        source: { provider: 'mock', model: 'mock-model' },
      })],
    }))
    expect(request.messages).toEqual([{
      role: 'assistant',
      content: '',
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'list_emails', arguments: '{"limit":2}' },
      }],
    }])
  })

  it('serializes a tool result as a tool message with the error prefix', () => {
    const ok = createToolResultMessage({
      callId: ToolCallId('call_1'),
      content: [{ type: 'text', text: '2 message(s):' }],
      isError: false,
    })
    const err = createToolResultMessage({
      callId: ToolCallId('call_2'),
      content: [{ type: 'text', text: 'boom' }],
      isError: true,
    })
    const request = serializeRequest(options({ messages: [ok, err] }))
    expect(request.messages).toEqual([
      { role: 'tool', tool_call_id: 'call_1', content: '2 message(s):' },
      { role: 'tool', tool_call_id: 'call_2', content: 'Error: boom' },
    ])
  })

  it('emits tool results before user text within one user message (M8)', () => {
    // OpenAI wire rule: role:'tool' messages must immediately follow the
    // assistant message carrying the tool_calls — so when a user message
    // bundles a reply with pending tool results, the tool messages come first.
    const message = createUserMessage({
      content: [
        { type: 'text', text: 'and now the next step' },
        {
          type: 'tool-result',
          toolCallId: ToolCallId('c1'),
          content: [{ type: 'text', text: '2 message(s):' }],
          isError: false,
        },
      ],
      source: { kind: 'user' },
    })
    const request = serializeRequest(options({ messages: [message] }))
    expect(request.messages).toEqual([
      { role: 'tool', tool_call_id: 'c1', content: '2 message(s):' },
      { role: 'user', content: 'and now the next step' },
    ])
  })

  it('drops image and reasoning blocks', () => {
    const request = serializeRequest(options({
      messages: [createUserMessage({
        content: [
          { type: 'text', text: 'visible' },
          { type: 'reasoning', text: 'hidden' },
        ],
        source: { kind: 'user' },
      })],
    }))
    expect(request.messages).toEqual([{ role: 'user', content: 'visible' }])
  })

  it('passes sampling parameters through', () => {
    const request = serializeRequest(options({
      temperature: 0.2,
      maxTokens: 123,
      stop: ['\n\n'],
      tools: [{ name: 'list_emails', description: 'list', parameters: {} }],
    }))
    expect(request.temperature).toBe(0.2)
    expect(request.max_tokens).toBe(123)
    expect(request.stop).toEqual(['\n\n'])
    expect(request.tools).toEqual([
      { type: 'function', function: { name: 'list_emails', description: 'list', parameters: {} } },
    ])
  })

  it('omits sampling parameters when unset', () => {
    const request = serializeRequest(options({}))
    expect(request.temperature).toBeUndefined()
    expect(request.max_tokens).toBeUndefined()
    expect(request.stop).toBeUndefined()
    expect(request.tools).toBeUndefined()
  })

  it('round-trips a realistic three-turn conversation', () => {
    const request = serializeRequest(options({
      messages: [
        createUserMessage({ content: [{ type: 'text', text: 'show unread' }], source: { kind: 'user' } }),
        createAssistantMessage({
          content: [
            { type: 'text', text: 'Checking.' },
            { type: 'tool-call', id: ToolCallId('c9'), name: 'list_emails', arguments: '{}' },
          ],
          source: { provider: 'mock', model: 'mock-model' },
        }),
        createToolResultMessage({ callId: ToolCallId('c9'), content: [{ type: 'text', text: '1 message' }], isError: false }),
      ],
    }))
    expect(request.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool'])
  })
})
