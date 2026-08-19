import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ConversationManager } from '../src/conversations.js'
import { newSessionIdFor, sessionIdFor } from '../src/util.js'
import { message, testConfig } from './fixtures.js'

function imageLimits() {
  return { maxImagesPerMessage: 4, maxMessageImageBytes: 100, maxImageBytes: 100 }
}

describe('ConversationManager', () => {
  it('creates a persistent preset-mounted Agent and returns model text plus images', async () => {
    const events: unknown[] = []
    const ref = { attachmentId: 'sha256:reply', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }
    const agent = {
      status: 'idle', options: { provider: 'deepseek', model: 'chat' },
      session: { events, header: { cwd: '/tmp/dingtalk-test' } }, inject: vi.fn(),
      ctx: { on: vi.fn(() => vi.fn()) },
      followup: vi.fn(() => {
        events.push({ type: 'assistant/message', data: { message: { content: [
          { type: 'text', text: 'hello dingtalk' }, { type: 'image', attachment: ref },
        ] } } })
        events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
      }),
      whenIdle: vi.fn(async () => undefined),
    }
    const mountedContext = {}
    const mount = vi.fn(async () => ({ id: 'standard' }))
    const create = vi.fn(async (options: { setup: (ctx: object) => Promise<void> }) => {
      await options.setup(mountedContext)
      return { agent, dispose: vi.fn(async () => undefined) }
    })
    const ctx = {
      sessionPersistence: { list: vi.fn(async () => []) },
      agentDefaultModel: { currentSelection: vi.fn(() => ({ provider: 'deepseek', model: 'chat' })) },
      agentPresets: { resolve: vi.fn(async (id: string) => ({ id })), mount },
      agents: { create, resume: vi.fn(), get: vi.fn() },
      llm: { resolveModelInfo: vi.fn(async () => ({ inputModalities: ['text'] })) },
      attachments: {
        imageLimits: imageLimits(),
        readImage: vi.fn(async () => ({ ref, data: new Uint8Array([1, 2, 3]) })), saveImage: vi.fn(),
      },
    } as never
    const manager = new ConversationManager(ctx, testConfig())
    await manager.initialize()
    const reply = await manager.process(message('hi'), { downloadImage: vi.fn(), downloadFile: vi.fn() } as never)
    expect(reply.text).toBe('hello dingtalk')
    expect(reply.images).toHaveLength(1)
    expect(agent.inject).toHaveBeenCalledTimes(2)
    expect(agent.inject).toHaveBeenLastCalledWith(expect.objectContaining({
      content: [expect.objectContaining({ text: expect.stringContaining('DingTalk channel file delivery v1') })],
    }))
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ agentPreset: 'standard' }), setup: expect.any(Function),
    }))
    expect(mount).toHaveBeenCalledWith(mountedContext, 'standard')
    await manager.dispose()
  })

  it('executes registered slash commands without sending them to the model', async () => {
    const agent = {
      status: 'idle', options: { provider: 'deepseek', model: 'chat' },
      session: { events: [], header: { cwd: '/tmp/dingtalk-test' } }, inject: vi.fn(),
      ctx: { on: vi.fn(() => vi.fn()) },
      followup: vi.fn(), whenIdle: vi.fn(async () => undefined),
    }
    const execute = vi.fn(async (_agent: unknown, line: string) => line === '/compact'
      ? { result: { kind: 'success' as const, text: 'Compacted history.' } }
      : undefined)
    const ctx = {
      sessionPersistence: { list: vi.fn(async () => []) },
      agentDefaultModel: { currentSelection: vi.fn(() => ({ provider: 'deepseek', model: 'chat' })) },
      agentPresets: { resolve: vi.fn(async (id: string) => ({ id })), mount: vi.fn() },
      agents: { create: vi.fn(async () => ({ agent, dispose: vi.fn() })), resume: vi.fn(), get: vi.fn() },
      commands: { execute, list: vi.fn(() => [{ name: 'compact' }]) },
    } as never
    const manager = new ConversationManager(ctx, testConfig())
    await manager.initialize()
    expect((await manager.executeCommand(message('/compact'))).text).toBe('Compacted history.')
    expect(execute).toHaveBeenCalledWith(agent, '/compact', expect.any(AbortSignal))
    expect((await manager.executeCommand(message('/unknown'))).text).toContain('未知斜命令')
    expect(agent.followup).not.toHaveBeenCalled()
    await manager.dispose()
  })

  it('starts a blank successor session and routes later messages to it', async () => {
    const agents = [0, 1].map((index) => {
      const events: unknown[] = []
      return {
        status: 'idle', options: { provider: 'deepseek', model: 'chat' },
        session: { events, header: { cwd: '/tmp/dingtalk-test' } }, inject: vi.fn(),
        ctx: { on: vi.fn(() => vi.fn()) },
        followup: vi.fn(() => {
          events.push({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: `reply-${index}` }] } } })
          events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
        }),
        whenIdle: vi.fn(async () => undefined),
      }
    })
    const handles = agents.map(agent => ({ agent, dispose: vi.fn(async () => undefined) }))
    let creation = 0
    const create = vi.fn(async (_options: { sessionId: unknown }) => handles[creation++]!)
    const ctx = {
      sessionPersistence: { list: vi.fn(async () => []) },
      agentDefaultModel: { currentSelection: vi.fn(() => ({ provider: 'deepseek', model: 'chat' })) },
      agentPresets: { resolve: vi.fn(async (id: string) => ({ id })), mount: vi.fn() },
      agents: { create, resume: vi.fn(), get: vi.fn() },
      llm: { resolveModelInfo: vi.fn(async () => ({ inputModalities: ['text'] })) },
      attachments: { imageLimits: imageLimits(), readImage: vi.fn(), saveImage: vi.fn() },
    } as never
    const manager = new ConversationManager(ctx, testConfig())
    await manager.initialize()
    expect((await manager.process(message('before'), {} as never)).text).toBe('reply-0')
    expect((await manager.startNew(message('/new'))).text).toContain('已新建会话')
    expect((await manager.process(message('after'), {} as never)).text).toBe('reply-1')
    expect(create).toHaveBeenCalledTimes(2)
    expect(String(create.mock.calls[1]![0].sessionId)).toMatch(/^dingtalk-v2-single-[a-f0-9]{32}-new-[a-f0-9-]+$/)
    expect(handles[0]?.dispose).toHaveBeenCalledOnce()
    await manager.dispose()
  })

  it('restores the newest persisted successor and mounts its recorded preset', async () => {
    const inbound = message('after restart')
    const baseId = sessionIdFor('ding_test_client', inbound)
    const older = newSessionIdFor(baseId)
    const newest = newSessionIdFor(baseId)
    const events: unknown[] = []
    const agent = {
      status: 'idle', options: { provider: 'deepseek', model: 'chat' },
      session: { events, header: { cwd: '/tmp/dingtalk-test' } }, inject: vi.fn(),
      ctx: { on: vi.fn(() => vi.fn()) },
      followup: vi.fn(() => {
        events.push({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'resumed' }] } } })
        events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
      }), whenIdle: vi.fn(async () => undefined),
    }
    const mountedContext = {}
    const mount = vi.fn()
    const resume = vi.fn(async (options: { setup: (ctx: object) => Promise<void> }) => {
      await options.setup(mountedContext)
      return { agent, dispose: vi.fn() }
    })
    const ctx = {
      sessionPersistence: {
        list: vi.fn(async () => [
          { version: 0, id: baseId, createdAt: 100 },
          { version: 0, id: older, createdAt: 200, agentPreset: 'minimal' },
          { version: 0, id: newest, createdAt: 300, agentPreset: 'standard' },
        ]),
        inspect: vi.fn(async () => ({
          meta: { version: 0, id: newest, createdAt: 300, agentPreset: 'standard' },
          events: [{ type: 'agent-preset/selected', seq: 1, time: 1, data: { agentPreset: 'code' } }],
        })),
      },
      agentDefaultModel: { currentSelection: vi.fn(() => ({ provider: 'deepseek', model: 'chat' })) },
      agentPresets: { resolve: vi.fn(async (id: string) => ({ id })), mount },
      agents: { create: vi.fn(), resume, get: vi.fn() },
      llm: { resolveModelInfo: vi.fn(async () => ({ inputModalities: ['text'] })) },
      attachments: { imageLimits: imageLimits(), readImage: vi.fn(), saveImage: vi.fn() },
    } as never
    const manager = new ConversationManager(ctx, testConfig())
    await manager.initialize()
    expect((await manager.process(inbound, {} as never)).text).toBe('resumed')
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ resumeSessionId: newest }))
    expect(mount).toHaveBeenCalledWith(mountedContext, 'code')
    await manager.dispose()
  })

  it('uses the configured preset as explicit fallback for an unrecorded persisted session', async () => {
    const inbound = message('fallback')
    const id = sessionIdFor('ding_test_client', inbound)
    const events: unknown[] = []
    const agent = {
      status: 'idle', options: { provider: 'deepseek', model: 'chat' },
      session: { events, header: { cwd: '/tmp/dingtalk-test' } }, inject: vi.fn(),
      ctx: { on: vi.fn(() => vi.fn()) },
      followup: vi.fn(() => {
        events.push({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'fallback reply' }] } } })
        events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
      }), whenIdle: vi.fn(async () => undefined),
    }
    const mountedContext = {}
    const mount = vi.fn()
    const resume = vi.fn(async (options: { setup: (ctx: object) => Promise<void> }) => {
      await options.setup(mountedContext)
      return { agent, dispose: vi.fn() }
    })
    const header = { version: 0, id, createdAt: 100, cwd: '/tmp/dingtalk-test' }
    const ctx = {
      sessionPersistence: { list: vi.fn(async () => [header]), inspect: vi.fn(async () => ({ meta: header, events: [] })) },
      agentDefaultModel: { currentSelection: vi.fn(() => ({ provider: 'deepseek', model: 'chat' })) },
      agentPresets: { resolve: vi.fn(async (presetId: string) => ({ id: presetId })), mount },
      agents: { create: vi.fn(), resume, get: vi.fn() },
      llm: { resolveModelInfo: vi.fn(async () => ({ inputModalities: ['text'] })) },
      attachments: { imageLimits: imageLimits(), readImage: vi.fn(), saveImage: vi.fn() },
    } as never
    const manager = new ConversationManager(ctx, testConfig({ agentPreset: 'minimal' }))
    await manager.initialize()
    expect((await manager.process(inbound, {} as never)).text).toBe('fallback reply')
    expect(mount).toHaveBeenCalledWith(mountedContext, 'minimal')
    await manager.dispose()
  })

  it('borrows an existing live Agent and sends only the current turn final reply', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-dingtalk-final-file-'))
    await writeFile(join(cwd, 'final.csv'), 'id,value\n1,ready\n')
    const events: unknown[] = []
    const agent = {
      status: 'idle', options: { provider: 'deepseek', model: 'chat' }, session: { events, header: { cwd } }, inject: vi.fn(),
      ctx: { on: vi.fn(() => vi.fn()) },
      followup: vi.fn(() => {
        events.push({ type: 'assistant/message', data: { message: { content: [
          { type: 'text', text: 'intermediate tool planning' },
          { type: 'tool-call', id: 'c1', name: 'list_files', arguments: '{}' },
        ] } } })
        events.push({ type: 'tool/call', data: { callId: 'c1' } })
        events.push({ type: 'tool/result', data: { message: { content: [{ type: 'tool-result', isError: false }] } } })
        events.push({ type: 'assistant/message', data: { message: { content: [
          { type: 'text', text: 'final visible reply [下载文件](final.csv)' },
        ] } } })
        events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
      }), whenIdle: vi.fn(async () => undefined),
    }
    const create = vi.fn()
    const resume = vi.fn()
    const ctx = {
      sessionPersistence: { list: vi.fn(async () => []) },
      agents: { create, resume, get: vi.fn(() => agent) },
      llm: { resolveModelInfo: vi.fn(async () => ({ inputModalities: ['text'] })) },
      attachments: { imageLimits: imageLimits(), readImage: vi.fn(), saveImage: vi.fn() },
    } as never
    const manager = new ConversationManager(ctx, testConfig({ cwd }))
    try {
      await manager.initialize()
      const reply = await manager.process(message('use live writer'), {} as never)
      expect(reply.text).toBe('final visible reply [下载文件](final.csv)')
      expect(reply.text).not.toContain('intermediate')
      expect(reply.files.map(file => file.name)).toEqual(['final.csv'])
      expect(Buffer.from(reply.files[0]!.data).toString()).toBe('id,value\n1,ready\n')
      expect(agent.whenIdle).toHaveBeenCalledTimes(2)
      expect(create).not.toHaveBeenCalled()
      expect(resume).not.toHaveBeenCalled()
    } finally {
      await manager.dispose()
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
