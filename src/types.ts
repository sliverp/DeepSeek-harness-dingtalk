/** DingTalk Stream robot callback fields used by this channel. */
export interface DingTalkMessage {
  msgId: string
  msgtype: string
  conversationId: string
  conversationType: '1' | '2' | string
  conversationTitle?: string
  senderStaffId?: string
  senderId?: string
  senderNick?: string
  sessionWebhook: string
  robotCode?: string
  text?: {
    content?: string
    isReplyMsg?: boolean
    repliedMsg?: unknown
  }
  content?: unknown
  richText?: { richTextList?: unknown[] }
}

/** Raw callback delivered by dingtalk-stream. */
export interface DingTalkStreamCallback {
  headers?: { messageId?: string }
  data?: string
}

/** Parse and minimally validate one untrusted Stream callback body. */
export function parseDingTalkMessage(value: string): DingTalkMessage {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('DingTalk Stream callback data is not valid JSON')
  }
  if (!isRecord(parsed)) throw new Error('DingTalk Stream callback data must be an object')
  const msgId = requiredString(parsed, 'msgId')
  const conversationId = requiredString(parsed, 'conversationId')
  const conversationType = requiredString(parsed, 'conversationType')
  const sessionWebhook = requiredHttpsUrl(parsed, 'sessionWebhook')
  const msgtype = typeof parsed.msgtype === 'string' && parsed.msgtype.trim() ? parsed.msgtype.trim() : 'text'
  return {
    ...(parsed as Omit<DingTalkMessage, 'msgId' | 'msgtype' | 'conversationId' | 'conversationType' | 'sessionWebhook'>),
    msgId,
    msgtype,
    conversationId,
    conversationType,
    sessionWebhook,
  }
}

function requiredString(value: Record<string, unknown>, key: string): string {
  const field = value[key]
  if (typeof field !== 'string' || !field.trim()) throw new Error(`DingTalk message ${key} is missing`)
  return field.trim()
}

function requiredHttpsUrl(value: Record<string, unknown>, key: string): string {
  const field = requiredString(value, key)
  const url = new URL(field)
  if (url.protocol !== 'https:') throw new Error(`DingTalk message ${key} must use HTTPS`)
  return url.toString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
