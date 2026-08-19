import { describe, expect, it, vi } from 'vitest'
import type { DingTalkApiPort } from '../src/api.js'
import { DingTalkHarnessBridge } from '../src/bridge.js'
import type { DingTalkStreamPort } from '../src/stream.js'
import type { DingTalkMessage } from '../src/types.js'
import { message, testConfig } from './fixtures.js'

class FakeStream implements DingTalkStreamPort {
  readonly connectMock = vi.fn()
  readonly disconnect = vi.fn(async () => undefined)
  private handler: ((message: DingTalkMessage) => Promise<void>) | undefined

  async connect(handler: (message: DingTalkMessage) => Promise<void>): Promise<void> {
    this.handler = handler
    this.connectMock()
  }

  async emit(value: DingTalkMessage): Promise<void> {
    await this.handler?.(value)
  }
}

class FakeApi implements DingTalkApiPort {
  readonly texts: string[] = []
  readonly images: Uint8Array[] = []
  readonly files: Array<{ data: Uint8Array; name: string }> = []
  readonly downloadImage = vi.fn(async () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  readonly downloadFile = vi.fn(async () => Buffer.from('file'))

  async sendText(_webhook: string, text: string): Promise<void> { this.texts.push(text) }
  async sendImage(_webhook: string, data: Uint8Array): Promise<void> { this.images.push(data) }
  async sendFile(_webhook: string, data: Uint8Array, name: string): Promise<void> { this.files.push({ data, name }) }
}

function testLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}

function commandContext(secret: string | null = 'managed-secret', logger = testLogger()): never {
  return {
    logger: vi.fn(() => logger),
    credentials: { resolve: vi.fn(async () => secret === null ? undefined : { value: secret, source: 'test' }) },
    sessionPersistence: { list: vi.fn(async () => []) },
  } as never
}

function agentContext(): never {
  const ctx = commandContext() as unknown as Record<string, unknown>
  const events: unknown[] = []
  const ref = { attachmentId: 'sha256:reply', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }
  const agent = {
    status: 'idle', options: { provider: 'deepseek', model: 'chat' },
    session: { events, header: { cwd: '/tmp/dingtalk-test' } }, inject: vi.fn(),
    ctx: { on: vi.fn(() => vi.fn()) },
    followup: vi.fn(() => {
      events.push({ type: 'assistant/message', data: { message: { content: [
        { type: 'text', text: 'model reply' }, { type: 'image', attachment: ref },
      ] } } })
      events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
    }),
    whenIdle: vi.fn(async () => undefined), cancel: vi.fn(),
  }
  ctx.agentDefaultModel = { currentSelection: vi.fn(() => ({ provider: 'deepseek', model: 'chat' })) }
  ctx.agentPresets = { resolve: vi.fn(async (id: string) => ({ id })), mount: vi.fn() }
  ctx.commands = { execute: vi.fn(), list: vi.fn(() => []) }
  ctx.llm = { resolveModelInfo: vi.fn(async () => ({ inputModalities: ['text'] })) }
  ctx.agents = { create: vi.fn(async () => ({ agent, dispose: vi.fn(async () => undefined) })), get: vi.fn() }
  ctx.attachments = {
    imageLimits: { maxImagesPerMessage: 4, maxMessageImageBytes: 100, maxImageBytes: 100 },
    readImage: vi.fn(async () => ({ ref, data: new Uint8Array([1, 2, 3]) })), saveImage: vi.fn(),
  }
  return ctx as never
}

describe('DingTalkHarnessBridge', () => {
  it('authenticates the Stream client and replies to ping', async () => {
    const stream = new FakeStream()
    const api = new FakeApi()
    const streamFactory = vi.fn(() => stream)
    const bridge = new DingTalkHarnessBridge(commandContext(), testConfig(), streamFactory, () => api)
    await bridge.start()
    expect(streamFactory).toHaveBeenCalledWith(
      'ding_test_client',
      'managed-secret',
      expect.any(Object),
      expect.any(Function),
    )
    await stream.emit(message('/bot-ping'))
    expect(api.texts[0]).toContain('pong')
    await bridge.stop()
    expect(stream.disconnect).toHaveBeenCalledOnce()
  })

  it('stays inactive when the Client ID is absent', async () => {
    const logger = testLogger()
    const ctx = commandContext('managed-secret', logger) as unknown as {
      credentials: { resolve: ReturnType<typeof vi.fn> }
    }
    const streamFactory = vi.fn()
    const apiFactory = vi.fn()
    const bridge = new DingTalkHarnessBridge(
      ctx as never,
      testConfig({ clientId: '' }),
      streamFactory as never,
      apiFactory as never,
    )
    await expect(bridge.start()).resolves.toBeUndefined()
    expect(ctx.credentials.resolve).not.toHaveBeenCalled()
    expect(streamFactory).not.toHaveBeenCalled()
    expect(apiFactory).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('inactive'))
  })

  it('stays inactive when the Client Secret reference is empty', async () => {
    const logger = testLogger()
    const ctx = commandContext('managed-secret', logger) as unknown as {
      credentials: { resolve: ReturnType<typeof vi.fn> }
    }
    const streamFactory = vi.fn()
    const apiFactory = vi.fn()
    const bridge = new DingTalkHarnessBridge(
      ctx as never,
      testConfig({ clientSecretRef: '' }),
      streamFactory as never,
      apiFactory as never,
    )
    await expect(bridge.start()).resolves.toBeUndefined()
    expect(ctx.credentials.resolve).not.toHaveBeenCalled()
    expect(streamFactory).not.toHaveBeenCalled()
    expect(apiFactory).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('inactive'))
  })

  it('stays inactive before Stream construction when the credential is absent', async () => {
    const logger = testLogger()
    const streamFactory = vi.fn()
    const apiFactory = vi.fn()
    const bridge = new DingTalkHarnessBridge(
      commandContext(null, logger),
      testConfig(),
      streamFactory as never,
      apiFactory as never,
    )
    await expect(bridge.start()).resolves.toBeUndefined()
    expect(streamFactory).not.toHaveBeenCalled()
    expect(apiFactory).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('inactive'),
      JSON.stringify('DINGTALK_CLIENT_SECRET'),
    )
  })

  it('sends the built-in image diagnostic', async () => {
    const stream = new FakeStream()
    const api = new FakeApi()
    const bridge = new DingTalkHarnessBridge(commandContext(), testConfig(), () => stream, () => api)
    await bridge.start()
    await stream.emit(message('/bot-image-test'))
    expect(api.texts).toHaveLength(1)
    expect(api.images).toHaveLength(1)
    await bridge.stop()
  })

  it('sends the built-in file diagnostic', async () => {
    const stream = new FakeStream()
    const api = new FakeApi()
    const bridge = new DingTalkHarnessBridge(commandContext(), testConfig(), () => stream, () => api)
    await bridge.start()
    await stream.emit(message('/bot-file-test'))
    expect(api.texts).toEqual(['文件测试发送成功。'])
    expect(api.files.map(file => file.name)).toEqual(['dingtalk-file-test.txt'])
    await bridge.stop()
  })

  it('runs ordinary messages through Harness and sends model output', async () => {
    const stream = new FakeStream()
    const api = new FakeApi()
    const bridge = new DingTalkHarnessBridge(agentContext(), testConfig(), () => stream, () => api)
    await bridge.start()
    await stream.emit(message('hello model'))
    expect(api.texts).toEqual(['model reply'])
    expect(api.images).toHaveLength(1)
    await bridge.stop()
  })

  it('deduplicates messages and enforces direct/group allowlists', async () => {
    const stream = new FakeStream()
    const api = new FakeApi()
    const bridge = new DingTalkHarnessBridge(
      commandContext(),
      testConfig({ singlePolicy: 'allowlist', singleAllowFrom: ['staff-1'], groupPolicy: 'disabled' }),
      () => stream,
      () => api,
    )
    await bridge.start()
    await stream.emit(message('/bot-ping'))
    await stream.emit(message('/bot-ping'))
    await stream.emit(message('/bot-ping', { msgId: 'msg-2', conversationType: '2' }))
    expect(api.texts).toHaveLength(1)
    await bridge.stop()
  })
})
