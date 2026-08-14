import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, {
  CallId,
  LlmAdapter,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { ConversationManager } from '../src/conversations.js'
import { sessionIdFor } from '../src/util.js'
import { message, testConfig } from './fixtures.js'

const FORBIDDEN_DSML = ['<｜｜DSML｜｜tool_calls>', '<｜｜DSML｜｜invoke>']

function toolCallResponse(): StreamChunk[] {
  const args = JSON.stringify({ path: '.' })
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '正在调用目录工具。' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '正在调用目录工具。' } },
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 1, id: CallId('call-list'), name: 'list_files', argumentsDelta: args },
    {
      type: 'block-end', index: 1,
      block: { type: 'tool-call', id: CallId('call-list'), name: 'list_files', arguments: args },
    },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function textResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

class ToolLoopAdapter extends LlmAdapter {
  private readonly responses = [toolCallResponse(), textResponse('当前文件：README.md、src、tests。')]

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    const response = this.responses.shift()
    if (response === undefined) throw new Error('tool-loop test adapter script exhausted')
    for (const chunk of response) yield chunk
  }
}

async function runtime(root: string, executions: string[]): Promise<{
  ctx: Context
  mount: ReturnType<typeof vi.fn>
}> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, { persona: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(JsonlSessionPersistence, {
    root,
    compression: 'none',
    packChunks: false,
    writeBatchMaxDelayMs: 1,
  })
  await ctx.plugin(AgentLoop, { agents: [] })

  ctx.llm.registerAdapter(['mock'], new ToolLoopAdapter())
  const mount = vi.fn(async (agentCtx: Context, presetId: string) => {
    agentCtx.tools.register(defineContentToolFixture({
      name: 'list_files',
      description: 'List files in a directory',
      parameters: { path: { type: 'string', required: true } },
      async execute(args) {
        executions.push(args.path)
        return [{ type: 'text', text: 'README.md\nsrc\ntests' }]
      },
    }))
    return { id: presetId }
  })
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'mock', model: 'tool-loop' }),
  })
  ctx.provide('agentPresets', {
    resolve: (id: string) => Promise.resolve({ id }),
    mount,
  })
  ctx.provide('attachments', {
    imageLimits: { maxImagesPerMessage: 4, maxMessageImageBytes: 1_000, maxImageBytes: 1_000 },
    readImage: () => Promise.reject(new Error('unexpected image read')),
    saveImage: () => Promise.reject(new Error('unexpected image save')),
  })
  return { ctx, mount }
}

describe('ConversationManager real Agent Loop', () => {
  it('executes structured tools on create and persisted resume while sending only the final reply', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-dingtalk-tool-loop-'))
    const executions: string[] = []
    const contexts: Context[] = []
    const outbound: string[] = []
    const inbound = message('我当前有啥文件？')
    const config = testConfig({ cwd: root, agentPreset: 'standard' })
    const sessionId = SessionId(sessionIdFor('ding_test_client', inbound))

    try {
      const first = await runtime(root, executions)
      contexts.push(first.ctx)
      const firstManager = new ConversationManager(first.ctx, config)
      await firstManager.initialize()
      const firstReply = await firstManager.process(inbound, {} as never)
      outbound.push(firstReply.text)

      const firstAgent = first.ctx.agents.get(sessionId)
      expect(firstAgent?.session.header.agentPreset).toBe('standard')
      expect(first.mount).toHaveBeenCalledWith(expect.anything(), 'standard')
      expect(firstReply.text).toBe('当前文件：README.md、src、tests。')
      expect(firstReply.text).not.toContain('正在调用目录工具')
      expect(firstAgent?.session.events.filter(event => event.type === 'tool/call')).toHaveLength(1)
      expect(firstAgent?.session.events.filter(event => event.type === 'tool/result')).toHaveLength(1)
      await firstManager.dispose()
      await first.ctx.fiber.dispose()
      contexts.pop()

      const second = await runtime(root, executions)
      contexts.push(second.ctx)
      const secondManager = new ConversationManager(second.ctx, config)
      await secondManager.initialize()
      const secondReply = await secondManager.process(inbound, {} as never)
      outbound.push(secondReply.text)

      const resumed = second.ctx.agents.get(sessionId)
      expect(second.mount).toHaveBeenCalledWith(expect.anything(), 'standard')
      expect(secondReply.text).toBe('当前文件：README.md、src、tests。')
      expect(resumed?.session.events.filter(event => event.type === 'tool/call')).toHaveLength(2)
      expect(resumed?.session.events.filter(event => event.type === 'tool/result')).toHaveLength(2)
      expect(executions).toEqual(['.', '.'])

      const assistantTexts = resumed?.session.events.flatMap(event => event.type === 'assistant/message'
        ? event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
        : []) ?? []
      for (const text of [...outbound, ...assistantTexts]) {
        for (const marker of FORBIDDEN_DSML) expect(text).not.toContain(marker)
      }
      await secondManager.dispose()
    } finally {
      await Promise.allSettled(contexts.map(ctx => ctx.fiber.dispose()))
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)
})
