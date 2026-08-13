import { describe, expect, it, vi } from 'vitest'
import { ConversationManager } from '../src/conversations.js'
import { message, testConfig } from './fixtures.js'

describe('ConversationManager', () => {
  it('creates a persistent Harness agent and returns model text plus images', async () => {
    const events: unknown[] = []
    const ref = { attachmentId: 'sha256:reply', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }
    const agent = {
      status: 'idle', options: { provider: 'deepseek', model: 'chat' }, session: { events }, inject: vi.fn(),
      followup: vi.fn(() => {
        events.push({ type: 'assistant/message', data: { message: { content: [
          { type: 'text', text: 'hello dingtalk' }, { type: 'image', attachment: ref },
        ] } } })
        events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
      }),
      whenIdle: vi.fn(async () => undefined),
    }
    const ctx = {
      sessionPersistence: { list: vi.fn(async () => []) },
      agentDefaultModel: { currentSelection: vi.fn(() => ({ provider: 'deepseek', model: 'chat' })) },
      agents: { create: vi.fn(async () => ({ agent, dispose: vi.fn(async () => undefined) })), resume: vi.fn(), get: vi.fn() },
      llm: { resolveModelInfo: vi.fn(async () => ({ inputModalities: ['text'] })) },
      attachments: {
        imageLimits: { maxImagesPerMessage: 4, maxMessageImageBytes: 100, maxImageBytes: 100 },
        readImage: vi.fn(async () => ({ ref, data: new Uint8Array([1, 2, 3]) })), saveImage: vi.fn(),
      },
    } as never
    const manager = new ConversationManager(ctx, testConfig())
    await manager.initialize()
    const reply = await manager.process(message('hi'), { downloadImage: vi.fn() } as never)
    expect(reply.text).toBe('hello dingtalk')
    expect(reply.images).toHaveLength(1)
    expect(agent.inject).toHaveBeenCalledOnce()
    await manager.dispose()
  })
})
