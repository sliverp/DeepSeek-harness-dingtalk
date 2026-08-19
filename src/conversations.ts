import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { resolveSessionPreset } from '@deepseek-ai/dsh-agent-presets'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { DingTalkApiPort } from './api.js'
import {
  type ApprovalCommand,
  type ResolvedApproval,
  DingTalkApprovalRegistry,
} from './approvals.js'
import type { Config } from './config.js'
import { extractMessage, inboundContent } from './inbound.js'
import { collectOutboundFiles, type OutboundFile } from './outbound-files.js'
import type { DingTalkMessage } from './types.js'
import { baseSessionIdOf, newSessionIdFor, sessionIdFor, withTimeout } from './util.js'

const FILE_DELIVERY_MARKER = '[DingTalk channel file delivery v1]'
const FILE_DELIVERY_INSTRUCTIONS = `${FILE_DELIVERY_MARKER} When the user asks you to send or return a workspace file, `
  + 'include an explicit Markdown link to that file in the final visible answer. Use an absolute path or a path relative '
  + 'to the session workspace, and only link regular files inside that workspace. The DingTalk channel will upload linked files.'

/** Completed response from one DingTalk-triggered Harness turn. */
export interface ConversationReply {
  text: string
  images: Array<{ data: Uint8Array; mediaType: string; name?: string }>
  files: OutboundFile[]
}

interface CommandRuntimePort {
  list(agent: Agent): ReadonlyArray<{ name: string }>
  execute(
    agent: Agent,
    line: string,
    signal: AbortSignal,
  ): Promise<{ result: { kind: 'success'; text?: string } | { kind: 'error'; text: string } } | undefined>
}

interface AgentLease {
  readonly agent: Agent
  readonly owned: boolean
  dispose(): Promise<void>
}

/** Owns deterministic DingTalk conversation agents and persisted resume lifecycle. */
export class ConversationManager {
  private readonly handles = new Map<string, AgentLease>()
  private readonly creations = new Map<string, Promise<AgentLease>>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly activeSessionIds = new Map<string, string>()
  private readonly fileInstructionsReady = new WeakSet<Agent>()
  private readonly approvals: DingTalkApprovalRegistry
  private persistedIds = new Set<string>()

  constructor(private readonly ctx: Context, private readonly config: Config) {
    this.approvals = new DingTalkApprovalRegistry(config.approvalTimeoutMs)
  }

  /** Snapshot persisted identities once before accepting traffic. */
  async initialize(): Promise<void> {
    const headers = await this.ctx.sessionPersistence.list()
    this.persistedIds = new Set(headers.map(header => String(header.id)))
    this.activeSessionIds.clear()
    const latest = new Map<string, { id: string; createdAt: number }>()
    for (const header of headers) {
      const id = String(header.id)
      const baseId = baseSessionIdOf(id)
      if (baseId === undefined) continue
      const candidate = { id, createdAt: header.createdAt }
      const current = latest.get(baseId)
      if (current === undefined
        || candidate.createdAt > current.createdAt
        || (candidate.createdAt === current.createdAt && candidate.id > current.id)) {
        latest.set(baseId, candidate)
      }
    }
    for (const [baseId, candidate] of latest) this.activeSessionIds.set(baseId, candidate.id)
  }

  /** Process one inbound message after earlier work in the same DingTalk conversation. */
  process(
    message: DingTalkMessage,
    api: DingTalkApiPort,
    sendApprovalPrompt: (text: string) => Promise<void> = () =>
      Promise.reject(new Error('DingTalk approval prompt sender is unavailable')),
  ): Promise<ConversationReply> {
    const baseId = this.baseId(message)
    return this.enqueue(baseId, () => this.processNow(this.activeId(baseId), message, api, sendApprovalPrompt))
  }

  /** Execute a registered Harness slash command without placing it in model history. */
  executeCommand(
    message: DingTalkMessage,
    sendApprovalPrompt: (text: string) => Promise<void> = () =>
      Promise.reject(new Error('DingTalk approval prompt sender is unavailable')),
  ): Promise<ConversationReply> {
    const baseId = this.baseId(message)
    return this.enqueue(baseId, () =>
      this.executeCommandNow(this.activeId(baseId), extractCommandLine(message), sendApprovalPrompt))
  }

  /** Start a blank, durable session for one DingTalk conversation and retain its old history. */
  startNew(message: DingTalkMessage): Promise<ConversationReply> {
    const baseId = this.baseId(message)
    return this.enqueue(baseId, async () => {
      const previousId = this.activeId(baseId)
      const nextId = newSessionIdFor(baseId)
      await this.getOrCreate(nextId)
      this.activeSessionIds.set(baseId, nextId)

      const previous = this.handles.get(previousId)
      if (previous !== undefined && previousId !== nextId) {
        this.handles.delete(previousId)
        await Promise.allSettled([previous.dispose()])
      }
      return {
        text: '已新建会话。接下来的消息将从空白上下文开始，原会话记录仍然保留。',
        images: [],
        files: [],
      }
    })
  }

  /** Cancel active work for one DingTalk conversation. */
  cancel(message: DingTalkMessage): boolean {
    const id = this.activeId(this.baseId(message))
    const approvalCancelled = this.approvals.cancelConversation(id)
    const agent = this.handles.get(id)?.agent ?? this.ctx.agents.get(SessionId(id))
    if (agent === undefined || agent.status === 'idle') return approvalCancelled
    agent.cancel({ kind: 'user' })
    return true
  }

  /** Resolve a pending approval from its originating DingTalk conversation. */
  decideApproval(message: DingTalkMessage, command: ApprovalCommand): ResolvedApproval | undefined {
    return this.approvals.decide(this.activeId(this.baseId(message)), command)
  }

  /** Dispose every bridge-owned Agent after queued message work settles. */
  async dispose(): Promise<void> {
    this.approvals.cancelAll()
    await Promise.allSettled(this.queues.values())
    await Promise.allSettled([...this.handles.values()].map(handle => handle.dispose()))
    this.handles.clear()
  }

  private async processNow(
    id: string,
    message: DingTalkMessage,
    api: DingTalkApiPort,
    sendApprovalPrompt: (text: string) => Promise<void>,
  ): Promise<ConversationReply> {
    const agent = (await this.getOrCreate(id)).agent
    const content = await inboundContent(
      this.ctx,
      this.config,
      api,
      message,
      await this.includeImages(agent),
      agent.session.header.cwd ?? this.config.cwd,
    )
    await this.waitForIdle(agent, 'DeepSeek Harness agent availability')
    this.ensureFileDeliveryInstructions(agent)
    const start = agent.session.events.length
    const stopApprovalAnswerer = agent.ctx.on(
      'approval/request',
      request => this.approvals.request(id, request, sendApprovalPrompt),
      { prepend: true },
    )
    try {
      agent.followup(createUserMessage({ content, source: { kind: 'user' } }))
      await this.waitForIdle(agent, 'DeepSeek Harness response')
      return this.collectReply(agent, agent.session.events.slice(start))
    } finally {
      stopApprovalAnswerer()
    }
  }

  private async executeCommandNow(
    id: string,
    line: string,
    sendApprovalPrompt: (text: string) => Promise<void>,
  ): Promise<ConversationReply> {
    const agent = (await this.getOrCreate(id)).agent
    await this.waitForIdle(agent, 'DeepSeek Harness agent availability')
    const commands = this.commands()
    const stopApprovalAnswerer = agent.ctx.on(
      'approval/request',
      request => this.approvals.request(id, request, sendApprovalPrompt),
      { prepend: true },
    )
    try {
      const execution = await withTimeout(
        commands.execute(agent, line, AbortSignal.timeout(this.config.responseTimeoutMs)),
        this.config.responseTimeoutMs,
        'DeepSeek Harness command',
      )
      if (execution === undefined) {
        const available = ['/new', ...commands.list(agent).map(command => `/${command.name}`)]
        return {
          text: `未知斜命令：${line.split(/\s+/, 1)[0] ?? line}\n可用命令：${available.join('、')}。发送 /bot-help 查看机器人命令。`,
          images: [],
          files: [],
        }
      }
      return {
        text: execution.result.text ?? (execution.result.kind === 'success' ? '命令执行成功。' : '命令执行失败。'),
        images: [],
        files: [],
      }
    } finally {
      stopApprovalAnswerer()
    }
  }

  private async includeImages(agent: Agent): Promise<boolean> {
    if (this.config.imageInputMode === 'always') return true
    if (this.config.imageInputMode === 'never') return false
    const { provider, model } = agent.options
    if (provider === undefined || model === undefined) return false
    const info = await this.ctx.llm.resolveModelInfo(provider, model)
    return info.inputModalities?.includes('image') ?? false
  }

  private async getOrCreate(id: string): Promise<AgentLease> {
    const existing = this.handles.get(id)
    if (existing !== undefined) {
      if (existing.owned || this.ctx.agents.get(SessionId(id)) === existing.agent) return existing
      this.handles.delete(id)
    }
    const live = this.borrowLive(id)
    if (live !== undefined) {
      this.handles.set(id, live)
      return live
    }
    const pending = this.creations.get(id)
    if (pending !== undefined) return pending
    const creation = this.createOrResume(id).finally(() => this.creations.delete(id))
    this.creations.set(id, creation)
    const handle = await creation
    this.handles.set(id, handle)
    return handle
  }

  private baseId(message: DingTalkMessage): string {
    return sessionIdFor(this.config.accountId || this.config.clientId, message)
  }

  private activeId(baseId: string): string {
    return this.activeSessionIds.get(baseId) ?? baseId
  }

  private enqueue<T>(baseId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(baseId) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(operation)
    const tracked = current.finally(() => {
      if (this.queues.get(baseId) === tracked) this.queues.delete(baseId)
    })
    this.queues.set(baseId, tracked)
    return current
  }

  private commands(): CommandRuntimePort {
    return (this.ctx as Context & { commands: CommandRuntimePort }).commands
  }

  private async createOrResume(id: string): Promise<AgentLease> {
    const sessionId = SessionId(id)
    const current = this.ctx.agentDefaultModel.currentSelection()
    const agentOptions = { provider: current.provider, model: current.model }
    if (this.persistedIds.has(id)) {
      const inspected = await this.ctx.sessionPersistence.inspect(sessionId)
      const recordedPreset = resolveSessionPreset({ header: inspected.meta, events: inspected.events })
      const composition = await this.resolveComposition(recordedPreset ?? this.config.agentPreset)
      try {
        return this.own(await this.ctx.agents.resume({
          resumeSessionId: sessionId,
          agentOptions,
          setup: composition.setup,
        }))
      } catch (error: unknown) {
        const live = this.borrowLive(id)
        if (live !== undefined) return live
        throw error
      }
    }

    const composition = await this.resolveComposition(this.config.agentPreset)
    let handle: AgentHandle
    try {
      handle = await this.ctx.agents.create({
        sessionId,
        meta: { cwd: this.config.cwd, agentPreset: composition.id },
        agentOptions,
        setup: composition.setup,
      })
    } catch (error: unknown) {
      const live = this.borrowLive(id)
      if (live !== undefined) return live
      throw error
    }
    this.persistedIds.add(id)
    handle.agent.inject(createUserMessage({
      content: [{ type: 'text', text: this.config.systemPrompt }],
      source: { kind: 'plugin', plugin: 'deepseek-harness-dingtalk', form: 'instructions' },
    }))
    this.ensureFileDeliveryInstructions(handle.agent)
    return this.own(handle)
  }

  private async resolveComposition(presetId: string): Promise<{
    id: string
    setup: (agentCtx: Context) => Promise<void>
  }> {
    const resolved = await this.ctx.agentPresets.resolve(presetId)
    return {
      id: resolved.id,
      setup: async (agentCtx) => {
        await this.ctx.agentPresets.mount(agentCtx, resolved.id)
      },
    }
  }

  private borrowLive(id: string): AgentLease | undefined {
    const agent = this.ctx.agents.get(SessionId(id))
    if (agent === undefined) return undefined
    return { agent, owned: false, dispose: () => Promise.resolve() }
  }

  private own(handle: AgentHandle): AgentLease {
    return { agent: handle.agent, owned: true, dispose: () => handle.dispose() }
  }

  private waitForIdle(agent: Agent, label: string): Promise<void> {
    return withTimeout(agent.whenIdle(), this.config.responseTimeoutMs, label)
  }

  private ensureFileDeliveryInstructions(agent: Agent): void {
    if (this.fileInstructionsReady.has(agent)) return
    this.fileInstructionsReady.add(agent)
    const alreadyRecorded = agent.session.events.some(event => event.type === 'user/message'
      && event.data.source.kind === 'plugin'
      && event.data.source.plugin === 'deepseek-harness-dingtalk'
      && event.data.content.some(block => block.type === 'text' && block.text.includes(FILE_DELIVERY_MARKER)))
    if (alreadyRecorded) return
    agent.inject(createUserMessage({
      content: [{ type: 'text', text: FILE_DELIVERY_INSTRUCTIONS }],
      source: { kind: 'plugin', plugin: 'deepseek-harness-dingtalk', form: 'instructions' },
    }))
  }

  private async collectReply(agent: Agent, events: readonly SessionEvent[]): Promise<ConversationReply> {
    const texts: string[] = []
    const images: ConversationReply['images'] = []
    const turnEndIndex = events.findIndex(event => event.type === 'turn/end')
    const turnEvents = turnEndIndex < 0 ? events : events.slice(0, turnEndIndex + 1)
    const finalMessage = [...turnEvents].reverse().find(event => event.type === 'assistant/message'
      && !event.data.message.content.some(block => block.type === 'tool-call'))
    if (finalMessage?.type === 'assistant/message') {
      for (const block of finalMessage.data.message.content) {
        if (block.type === 'text' && block.text.trim()) texts.push(block.text.trim())
        if (block.type === 'image') {
          const stored = await this.ctx.attachments.readImage(block.attachment)
          images.push({
            data: stored.data,
            mediaType: stored.ref.mediaType,
            ...(stored.ref.name === undefined ? {} : { name: stored.ref.name }),
          })
        }
      }
    }

    let text = texts.join('\n\n')
    const collected = await collectOutboundFiles(
      text,
      agent.session.header.cwd ?? this.config.cwd,
      this.config.maxReplyFiles,
      this.config.maxOutboundFileBytes,
    )
    if (collected.warnings.length > 0) {
      text = [text, ...collected.warnings.map(warning => `⚠️ ${warning}`)].filter(Boolean).join('\n\n')
    }

    const finalTurn = turnEndIndex < 0 ? undefined : events[turnEndIndex]
    if (texts.length === 0 && finalTurn?.type === 'turn/end' && finalTurn.data.reason.kind === 'error') {
      return { text: `处理失败（${finalTurn.data.reason.error.code}），请稍后重试。`, images, files: [] }
    }
    if (texts.length === 0 && images.length === 0 && collected.files.length === 0) {
      return { text: '处理完成，但没有生成可发送的内容。', images, files: [] }
    }
    return { text, images, files: collected.files }
  }
}

function extractCommandLine(message: DingTalkMessage): string {
  return extractMessage(message).text.trim()
}
