import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { DingTalkApiClient, type DingTalkApiPort } from './api.js'
import { parseApprovalCommand } from './approvals.js'
import type { Config } from './config.js'
import { ConversationManager, type ConversationReply } from './conversations.js'
import { extractMessage } from './inbound.js'
import { DingTalkStreamClient, type DingTalkStreamFactory, type DingTalkStreamPort } from './stream.js'
import type { DingTalkMessage } from './types.js'
import { SeenMessageIds, truncateText } from './util.js'

const OUTBOUND_TEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAYAAADDhn8LAAAACXBIWXMAAAPoAAAD6AG1e1JrAAACn0lEQVR4nO3XsZFCQRDEUDIhxA28g1gS4JwrCmQ8QwmoR/vh8Ty74MAN7K2DBzHicAP704FABCKQIxBH4CG4/3HgC+JwPB5HII7AQ3B9QRyBh+B81oGfWKIS1RGII/AQXF8QR+AhOH5iOQIPwf2WA/9BHJsH5wjEEXgIri+II/AQHD+xHIGH4PoP4gg8BOf3DvxJD4yAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwAroOBBIYAcs6EEhgBCzrQCCBEbCsA4EERsCyDgQSGAHLOhBIYAQs60AggRGwrAOBBEbAsg4EEhgByzoQSGAELOtAIIERsKwDgQRGwLIOBBIYAcs6EEhgBCzrQCCBEbCsA4EERsCyDgQSGAHLOhBIYAQs60AggRGwrAOBBEbAsg4EEhgBCzr4AVwXepBk5abggAAAAABJRU5ErkJggg==',
  'base64',
)

/** Live DingTalk Stream bridge backed by the official SDK and webhook API. */
export class DingTalkHarnessBridge {
  private readonly log
  private readonly seen: SeenMessageIds
  private readonly inFlight = new Set<Promise<void>>()
  private stream: DingTalkStreamPort | undefined
  private api: DingTalkApiPort | undefined
  private conversations: ConversationManager | undefined
  private stopping = false

  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
    private readonly streamFactory: DingTalkStreamFactory = (clientId, secret, resolved, reportReconnectError) =>
      new DingTalkStreamClient(clientId, secret, resolved, reportReconnectError),
    private readonly apiFactory: (clientId: string, secret: string, config: Config) => DingTalkApiPort =
      (clientId, secret, resolved) => new DingTalkApiClient(clientId, secret, resolved),
  ) {
    if (!isAbsolute(config.cwd)) throw new Error(`dingtalk-channel: cwd must be absolute, got ${JSON.stringify(config.cwd)}`)
    if (config.approvalTimeoutMs >= config.responseTimeoutMs) {
      throw new Error('dingtalk-channel: approvalTimeoutMs must be less than responseTimeoutMs')
    }
    this.log = ctx.logger('deepseek-harness-dingtalk')
    this.seen = new SeenMessageIds(config.maxSeenMessageIds)
  }

  /** Resolve the managed secret, authenticate, and open DingTalk Stream. */
  async start(): Promise<void> {
    if (!this.config.clientId.trim()) {
      this.log.info('DingTalk channel is inactive: configure clientId or DINGTALK_CLIENT_ID to enable it')
      return
    }
    if (!this.config.clientSecretRef.trim()) {
      this.log.warn('DingTalk channel is inactive: clientSecretRef is empty')
      return
    }
    const resolved = await this.ctx.credentials.resolve(credentialRef(this.config.clientSecretRef))
    const secret = resolved?.value.trim()
    if (!secret) {
      this.log.warn(
        'DingTalk channel is inactive: credential %s is not configured',
        JSON.stringify(this.config.clientSecretRef),
      )
      return
    }
    const api = this.apiFactory(this.config.clientId, secret, this.config)
    const stream = this.streamFactory(this.config.clientId, secret, this.config, error => {
      this.log.warn('DingTalk Stream reconnect failed; retrying in %dms: %s', this.config.reconnectDelayMs, String(error))
    })
    const conversations = new ConversationManager(this.ctx, this.config)
    this.api = api
    this.stream = stream
    this.conversations = conversations
    await conversations.initialize()
    await stream.connect(message => this.trackMessage(message))
    this.log.info('DingTalk Stream connected for client %s', shortId(this.config.clientId))
  }

  /** Stop event intake, settle owned messages, and close the Stream socket. */
  async stop(): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    if (this.stream !== undefined) await this.stream.disconnect()
    await Promise.allSettled(this.inFlight)
    if (this.conversations !== undefined) await this.conversations.dispose()
  }

  private async trackMessage(message: DingTalkMessage): Promise<void> {
    if (this.stopping || this.seen.hasOrAdd(message.msgId)) return
    const text = extractMessage(message).text.trim()
    const bypassCapacity = text.toLowerCase() === '/bot-cancel' || parseApprovalCommand(text) !== undefined
    while (!bypassCapacity && this.inFlight.size >= this.config.maxInFlightMessages && !this.stopping) {
      await Promise.race(this.inFlight)
    }
    if (this.stopping) return
    const task = this.handleMessage(message).catch(error => {
      this.log.error('DingTalk message %s failed: %s', shortId(message.msgId), String(error))
    })
    const tracked = task.finally(() => this.inFlight.delete(tracked))
    this.inFlight.add(tracked)
    return tracked
  }

  private async handleMessage(message: DingTalkMessage): Promise<void> {
    if (!this.allowed(message)) return
    const content = extractMessage(message).text.trim()
    const approvalCommand = parseApprovalCommand(content)
    if (approvalCommand === 'invalid') {
      await this.sendReply(message, {
        text: '审批命令格式不正确。请回复 /approve 123456 或 /reject 123456。',
        images: [],
        files: [],
      })
      return
    }
    if (approvalCommand !== undefined) {
      const resolved = this.requireConversations().decideApproval(message, approvalCommand)
      const text = resolved === undefined
        ? '没有找到待处理的审批 ' + approvalCommand.code + '；它可能已完成、取消或超时。'
        : resolved.outcome === 'allowed-once'
          ? '已批准 ' + resolved.toolName + '（' + resolved.code + '），正在继续执行。'
          : '已拒绝 ' + resolved.toolName + '（' + resolved.code + '）。'
      await this.sendReply(message, { text, images: [], files: [] })
      return
    }
    const command = content.split(/\s+/, 1)[0]?.toLowerCase()
    if (command === '/bot-ping') {
      await this.sendReply(message, { text: 'pong — DeepSeek Harness 钉钉机器人已连接。', images: [], files: [] })
      return
    }
    if (command === '/bot-help') {
      await this.sendReply(message, {
        text: [
          'DeepSeek Harness 钉钉机器人',
          '/bot-ping — 检查连通性',
          '/bot-image-test — 发送蓝色图片，检查图片链路',
          '/bot-file-test — 发送文本文件，检查文件链路',
          '/bot-status — 查看当前连接状态',
          '/bot-cancel — 取消当前生成',
          '/new — 新建会话并保留旧记录',
          '/approve 123456 — 批准一次待处理工具调用',
          '/reject 123456 — 拒绝一次待处理工具调用',
          '其他 Harness 斜命令会直接执行，不会发送给模型。',
          '普通消息会交给当前 Harness 默认模型处理；图片和普通文件会下载到当前会话工作目录。',
        ].join('\n'),
        images: [],
        files: [],
      })
      return
    }
    if (command === '/bot-image-test') {
      await this.sendReply(message, {
        text: '蓝色测试图片发送成功。',
        images: [{ data: OUTBOUND_TEST_PNG, mediaType: 'image/png', name: 'dingtalk-image-test.png' }],
        files: [],
      })
      return
    }
    if (command === '/bot-file-test') {
      await this.sendReply(message, {
        text: '文件测试发送成功。',
        images: [],
        files: [{ data: Buffer.from('DeepSeek Harness DingTalk file delivery is working.\n'), name: 'dingtalk-file-test.txt' }],
      })
      return
    }
    if (command === '/bot-status') {
      await this.sendReply(message, {
        text: '钉钉 Stream 长连接正常，DeepSeek Harness 会话按聊天独立持久化。',
        images: [],
        files: [],
      })
      return
    }
    if (command === '/bot-cancel') {
      const cancelled = this.requireConversations().cancel(message)
      await this.sendReply(message, {
        text: cancelled ? '已请求取消当前生成。' : '当前没有正在生成的回复。', images: [], files: [],
      })
      return
    }
    try {
      const conversations = this.requireConversations()
      const sendApprovalPrompt = (text: string) =>
        this.sendReply(message, { text, images: [], files: [] })
      const reply = command === '/new'
        ? await conversations.startNew(message)
        : content.startsWith('/')
          ? await conversations.executeCommand(message, sendApprovalPrompt)
          : await conversations.process(message, this.requireApi(), sendApprovalPrompt)
      await this.sendReply(message, reply)
    } catch (error) {
      this.log.error('DingTalk message processing failed: %s', String(error))
      await this.sendReply(message, { text: '处理消息时发生错误，请稍后重试。', images: [], files: [] })
    }
  }

  private allowed(message: DingTalkMessage): boolean {
    if (message.conversationType === '1') {
      const sender = message.senderStaffId || message.senderId || ''
      return this.config.singlePolicy === 'open'
        || (this.config.singlePolicy === 'allowlist' && this.config.singleAllowFrom.includes(sender))
    }
    if (this.config.groupPolicy === 'disabled') return false
    return this.config.groupPolicy === 'open' || this.config.groupAllowChats.includes(message.conversationId)
  }

  private async sendReply(message: DingTalkMessage, reply: ConversationReply): Promise<void> {
    const api = this.requireApi()
    const text = truncateText(reply.text, this.config.maxReplyChars)
    if (text) await api.sendText(message.sessionWebhook, text)
    for (const image of reply.images.slice(0, this.config.maxReplyImages)) {
      if (image.data.byteLength > this.config.maxOutboundImageBytes) {
        this.log.warn('Skipping DingTalk outbound image over %d bytes', this.config.maxOutboundImageBytes)
        continue
      }
      await api.sendImage(message.sessionWebhook, image.data, image.name)
    }
    for (const file of reply.files.slice(0, this.config.maxReplyFiles)) {
      if (file.data.byteLength === 0 || file.data.byteLength > this.config.maxOutboundFileBytes) {
        this.log.warn('Skipping DingTalk outbound file outside the 1..%d byte range', this.config.maxOutboundFileBytes)
        continue
      }
      await api.sendFile(message.sessionWebhook, file.data, file.name)
    }
  }

  private requireApi(): DingTalkApiPort {
    if (this.api === undefined) throw new Error('DingTalk API has not started')
    return this.api
  }

  private requireConversations(): ConversationManager {
    if (this.conversations === undefined) throw new Error('DingTalk conversations have not started')
    return this.conversations
  }
}

function shortId(value: string): string {
  return value.length <= 8 ? value : value.slice(0, 8)
}
