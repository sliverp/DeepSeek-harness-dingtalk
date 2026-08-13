import type { Context } from '@deepseek-ai/cordis'
import type { ImageMediaType } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { DingTalkApiPort } from './api.js'
import type { Config } from './config.js'
import type { DingTalkMessage } from './types.js'

/** Build durable DSH content blocks from a DingTalk callback. */
export async function inboundContent(
  ctx: Context,
  config: Config,
  api: DingTalkApiPort,
  message: DingTalkMessage,
  includeImages = true,
): Promise<ContentBlock[]> {
  const extracted = extractMessage(message)
  const scope = message.conversationType === '1' ? 'DingTalk private chat' : 'DingTalk group'
  const sender = message.senderStaffId || message.senderId || 'unknown'
  const textParts = [`[${scope} message from DingTalk user ${shortId(sender)}]`]
  if (extracted.text) textParts.push(extracted.text)
  const images: ContentBlock[] = []
  let totalBytes = 0
  for (const code of extracted.imageDownloadCodes.slice(0, ctx.attachments.imageLimits.maxImagesPerMessage)) {
    const remaining = ctx.attachments.imageLimits.maxMessageImageBytes - totalBytes
    const maxBytes = Math.min(ctx.attachments.imageLimits.maxImageBytes, remaining)
    if (maxBytes <= 0) break
    const data = await api.downloadImage(code)
    if (data.byteLength > maxBytes) throw new Error(`DingTalk image exceeds the ${maxBytes}-byte attachment limit`)
    const mediaType = detectImageMediaType(data)
    const ref = await ctx.attachments.saveImage({ data, mediaType })
    totalBytes += ref.bytes
    if (includeImages) {
      images.push({ type: 'image', attachment: ref })
    } else {
      textParts.push(`[DingTalk image stored as Harness attachment ${String(ref.attachmentId)}; the selected model is text-only.]`)
    }
  }
  if (!extracted.text && images.length === 0 && extracted.imageDownloadCodes.length === 0) {
    textParts.push(`[Unsupported DingTalk message type: ${message.msgtype}]`)
  }
  return [{ type: 'text', text: textParts.join('\n') }, ...images]
}

/** Extract model-visible text and picture download codes from known DingTalk message types. */
export function extractMessage(message: DingTalkMessage): { text: string; imageDownloadCodes: string[] } {
  const content = contentObject(message.content)
  switch (message.msgtype) {
    case 'text':
    case 'markdown':
      return { text: message.text?.content?.trim() || '', imageDownloadCodes: [] }
    case 'picture':
      return { text: '[图片]', imageDownloadCodes: stringArray(content.downloadCode) }
    case 'richText': {
      const items = Array.isArray(content.richText)
        ? content.richText
        : Array.isArray(message.richText?.richTextList) ? message.richText.richTextList : []
      const text: string[] = []
      const codes: string[] = []
      for (const item of items) {
        if (!isRecord(item)) continue
        if (typeof item.text === 'string' && item.text.trim()) text.push(item.text.trim())
        if (typeof item.downloadCode === 'string' && item.downloadCode.trim() && (item.type === undefined || item.type === 'picture')) {
          codes.push(item.downloadCode.trim())
        }
      }
      return { text: text.join('\n') || (codes.length ? '[图片]' : '[富文本消息]'), imageDownloadCodes: codes }
    }
    case 'audio':
      return { text: stringField(content.recognition) || '[语音消息]', imageDownloadCodes: [] }
    case 'file':
      return { text: `[文件: ${stringField(content.fileName) || 'unknown'}]`, imageDownloadCodes: [] }
    case 'video':
      return { text: '[视频]', imageDownloadCodes: [] }
    default:
      return { text: message.text?.content?.trim() || '', imageDownloadCodes: [] }
  }
}

/** Detect image formats accepted by Harness attachments from magic bytes. */
export function detectImageMediaType(data: Uint8Array): ImageMediaType {
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(data, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(data, [0x47, 0x49, 0x46, 0x38])) return 'image/gif'
  if (startsWith(data, [0x52, 0x49, 0x46, 0x46]) && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return 'image/webp'
  throw new Error('DingTalk image has an unsupported or unrecognized format')
}

function contentObject(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

function stringArray(value: unknown): string[] {
  return typeof value === 'string' && value.trim() ? [value.trim()] : []
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function startsWith(data: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((byte, index) => data[index] === byte)
}

function shortId(value: string): string {
  return value.length <= 8 ? value : value.slice(0, 8)
}
