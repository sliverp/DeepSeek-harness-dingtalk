import { createHash, randomUUID } from 'node:crypto'
import type { DingTalkMessage } from './types.js'

/** Deterministic, non-identifying DSH session id for one DingTalk conversation. */
export function sessionIdFor(accountId: string, message: Pick<DingTalkMessage, 'conversationType' | 'conversationId' | 'senderStaffId' | 'senderId'>): string {
  const direct = message.conversationType === '1'
  const peer = direct ? (message.senderStaffId || message.senderId || message.conversationId) : message.conversationId
  if (!peer) throw new Error('DingTalk message has no conversation identity')
  const digest = createHash('sha256').update(`${accountId}\0${direct ? 'single' : 'group'}\0${peer}`).digest('hex').slice(0, 32)
  return `dingtalk-v2-${direct ? 'single' : 'group'}-${digest}`
}

/** Return the deterministic base id for current-version DingTalk sessions. */
export function baseSessionIdOf(id: string): string | undefined {
  const match = /^(dingtalk-v2-(?:single|group)-[a-f0-9]{32})(?:-new-[a-f0-9-]+)?$/.exec(id)
  return match?.[1]
}

/** Create a collision-resistant successor while retaining the deterministic base. */
export function newSessionIdFor(baseId: string): string {
  if (baseSessionIdOf(baseId) !== baseId) throw new Error('DingTalk session base id is invalid')
  return `${baseId}-new-${randomUUID()}`
}

/** Bound Unicode text without splitting a code point. */
export function truncateText(text: string, maxChars: number, suffix = '\n\n[回复已截断]'): string {
  const normalized = text.trim()
  const points = [...normalized]
  if (points.length <= maxChars) return normalized
  const suffixPoints = [...suffix]
  const available = Math.max(0, maxChars - suffixPoints.length)
  return points.slice(0, available).join('') + (suffixPoints.length <= maxChars ? suffix : '')
}

/** Promise timeout with a stable caller-facing label. */
export async function withTimeout<T>(task: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      task,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Bounded duplicate detector for protocol and business message ids. */
export class SeenMessageIds {
  private readonly values = new Set<string>()

  constructor(private readonly maxEntries: number) {}

  /** Return true for a duplicate; otherwise remember the id. */
  hasOrAdd(id: string): boolean {
    if (this.values.has(id)) return true
    this.values.add(id)
    while (this.values.size > this.maxEntries) {
      const oldest = this.values.values().next().value
      if (oldest === undefined) break
      this.values.delete(oldest)
    }
    return false
  }
}
