import type { Config } from './config.js'

const API_BASE = 'https://api.dingtalk.com'
const OAPI_BASE = 'https://oapi.dingtalk.com'

/** DingTalk HTTP operations for webhook replies and media transfer. */
export interface DingTalkApiPort {
  sendText(sessionWebhook: string, text: string): Promise<void>
  sendImage(sessionWebhook: string, data: Uint8Array, fileName?: string): Promise<void>
  sendFile(sessionWebhook: string, data: Uint8Array, fileName: string): Promise<void>
  downloadImage(downloadCode: string): Promise<Buffer>
  downloadFile(downloadCode: string): Promise<Buffer>
}

interface CachedToken {
  value: string
  expiresAt: number
}

/** Official DingTalk OAuth, robot file, OAPI media, and session-webhook client. */
export class DingTalkApiClient implements DingTalkApiPort {
  private apiToken: CachedToken | undefined
  private oapiToken: CachedToken | undefined

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly config: Pick<Config,
      | 'apiTimeoutMs'
      | 'mediaDownloadTimeoutMs'
      | 'sendTimeoutMs'
      | 'sendRetries'
      | 'maxOutboundImageBytes'
      | 'maxOutboundFileBytes'
    >,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async sendText(sessionWebhook: string, text: string): Promise<void> {
    await this.sendWebhook(sessionWebhook, {
      msgtype: 'markdown',
      markdown: { title: 'DeepSeek Harness', text },
    })
  }

  async sendImage(sessionWebhook: string, data: Uint8Array, fileName = 'dingtalk-image.png'): Promise<void> {
    if (data.byteLength > this.config.maxOutboundImageBytes) {
      throw new Error(`DingTalk outbound image exceeds the ${this.config.maxOutboundImageBytes}-byte limit`)
    }
    const mediaUrl = await this.uploadImage(data, fileName)
    await this.sendWebhook(sessionWebhook, {
      msgtype: 'markdown',
      markdown: { title: fileName, text: `![${escapeMarkdown(fileName)}](${mediaUrl})` },
    })
  }

  async sendFile(sessionWebhook: string, data: Uint8Array, fileName: string): Promise<void> {
    if (data.byteLength === 0) throw new Error('DingTalk does not allow empty outbound files')
    if (data.byteLength > this.config.maxOutboundFileBytes) {
      throw new Error(`DingTalk outbound file exceeds the ${this.config.maxOutboundFileBytes}-byte limit`)
    }
    const safeName = safeFileName(fileName, 'dingtalk-file')
    const mediaId = await this.uploadMedia(data, safeName, 'file')
    await this.sendWebhook(sessionWebhook, {
      msgtype: 'file',
      file: {
        mediaId,
        fileName: safeName,
        fileType: fileExtension(safeName),
      },
    })
  }

  async downloadImage(downloadCode: string): Promise<Buffer> {
    return this.downloadFile(downloadCode)
  }

  async downloadFile(downloadCode: string): Promise<Buffer> {
    const token = await this.getApiToken()
    const response = await this.requestJson(`${API_BASE}/v1.0/robot/messageFiles/download`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-acs-dingtalk-access-token': token,
      },
      body: JSON.stringify({ downloadCode, robotCode: this.clientId }),
    }, this.config.apiTimeoutMs, 'DingTalk resource URL') as { downloadUrl?: string }
    const url = requiredHttpUrl(response.downloadUrl, 'DingTalk resource download URL')
    const downloaded = await fetchWithTimeout(this.fetchImpl, url, { method: 'GET' }, this.config.mediaDownloadTimeoutMs)
    if (!downloaded.ok) throw new Error(`DingTalk resource download failed with HTTP ${downloaded.status}`)
    return Buffer.from(await downloaded.arrayBuffer())
  }

  private async sendWebhook(sessionWebhook: string, body: unknown): Promise<void> {
    const url = requiredHttpsUrl(sessionWebhook, 'DingTalk session webhook')
    let lastError: unknown
    for (let attempt = 0; attempt <= this.config.sendRetries; attempt += 1) {
      try {
        const token = await this.getApiToken()
        const response = await fetchWithTimeout(this.fetchImpl, url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-acs-dingtalk-access-token': token,
          },
          body: JSON.stringify(body),
        }, this.config.sendTimeoutMs)
        if (!response.ok) throw new Error(`DingTalk webhook send failed with HTTP ${response.status}`)
        const result = await parseJsonResponse(response, 'DingTalk webhook send') as {
          errcode?: number
          code?: string
          success?: boolean
        }
        if (result.errcode !== undefined && result.errcode !== 0) throw new Error(`DingTalk webhook returned errcode ${result.errcode}`)
        if (result.code && result.code !== '0') throw new Error(`DingTalk webhook returned code ${result.code}`)
        if (result.success === false) throw new Error('DingTalk webhook returned success=false')
        return
      } catch (error) {
        lastError = error
        if (attempt < this.config.sendRetries) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)))
      }
    }
    throw lastError
  }

  private async uploadImage(data: Uint8Array, fileName: string): Promise<string> {
    const mediaId = await this.uploadMedia(data, safeFileName(fileName, 'dingtalk-image.png'), 'image')
    const cleanMediaId = mediaId.replace(/^@/, '')
    return `https://down.dingtalk.com/media/${encodeURIComponent(cleanMediaId)}`
  }

  private async uploadMedia(data: Uint8Array, fileName: string, type: 'image' | 'file'): Promise<string> {
    const token = await this.getOapiToken()
    const url = new URL(`${OAPI_BASE}/media/upload`)
    url.searchParams.set('access_token', token)
    url.searchParams.set('type', type)
    const form = new FormData()
    form.append('media', new Blob([new Uint8Array(data)], {
      type: type === 'image' ? imageContentType(data) : 'application/octet-stream',
    }), fileName)
    const result = await this.requestJson(url.toString(), { method: 'POST', body: form }, this.config.sendTimeoutMs, `DingTalk ${type} upload`) as {
      errcode?: number
      errmsg?: string
      media_id?: string
    }
    if (result.errcode !== 0 || !result.media_id?.trim()) {
      throw new Error(`DingTalk ${type} upload failed: ${result.errmsg || `errcode ${String(result.errcode)}`}`)
    }
    const mediaId = result.media_id.trim()
    return mediaId.startsWith('@') ? mediaId : `@${mediaId}`
  }

  private async getApiToken(): Promise<string> {
    const now = Date.now()
    if (this.apiToken !== undefined && this.apiToken.expiresAt > now + 60_000) return this.apiToken.value
    const response = await this.requestJson(`${API_BASE}/v1.0/oauth2/accessToken`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appKey: this.clientId, appSecret: this.clientSecret }),
    }, this.config.apiTimeoutMs, 'DingTalk API token') as { accessToken?: string; expireIn?: number }
    const value = response.accessToken?.trim()
    if (!value) throw new Error('DingTalk API token response has no accessToken')
    this.apiToken = { value, expiresAt: now + Math.max(60, Number(response.expireIn ?? 7_200)) * 1_000 }
    return value
  }

  private async getOapiToken(): Promise<string> {
    const now = Date.now()
    if (this.oapiToken !== undefined && this.oapiToken.expiresAt > now + 60_000) return this.oapiToken.value
    const url = new URL(`${OAPI_BASE}/gettoken`)
    url.searchParams.set('appkey', this.clientId)
    url.searchParams.set('appsecret', this.clientSecret)
    const response = await this.requestJson(url.toString(), { method: 'GET' }, this.config.apiTimeoutMs, 'DingTalk OAPI token') as {
      errcode?: number
      errmsg?: string
      access_token?: string
      expires_in?: number
    }
    const value = response.access_token?.trim()
    if (response.errcode !== 0 || !value) throw new Error(`DingTalk OAPI token failed: ${response.errmsg || String(response.errcode)}`)
    this.oapiToken = { value, expiresAt: now + Math.max(60, Number(response.expires_in ?? 7_200)) * 1_000 }
    return value
  }

  private async requestJson(url: string, init: RequestInit, timeoutMs: number, label: string): Promise<unknown> {
    const response = await fetchWithTimeout(this.fetchImpl, url, init, timeoutMs)
    if (!response.ok) throw new Error(`${label} failed with HTTP ${response.status}`)
    return parseJsonResponse(response, label)
  }
}

async function fetchWithTimeout(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function parseJsonResponse(response: Response, label: string): Promise<unknown> {
  const text = await response.text()
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    throw new Error(`${label} returned invalid JSON`)
  }
}

function requiredHttpsUrl(value: string | undefined, label: string): string {
  if (!value?.trim()) throw new Error(`${label} is missing`)
  const url = new URL(value)
  if (url.protocol !== 'https:') throw new Error(`${label} must use HTTPS`)
  return url.toString()
}

function requiredHttpUrl(value: string | undefined, label: string): string {
  if (!value?.trim()) throw new Error(`${label} is missing`)
  const url = new URL(value)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`${label} must use HTTP or HTTPS`)
  return url.toString()
}

function safeFileName(value: string, fallback: string): string {
  const normalized = value.trim().replace(/[\\/\0\r\n]/g, '_')
  return normalized || fallback
}

function fileExtension(value: string): string {
  const dot = value.lastIndexOf('.')
  return dot >= 0 && dot < value.length - 1 ? value.slice(dot + 1).toLowerCase() : 'file'
}

function escapeMarkdown(value: string): string {
  return value.replace(/[\[\]()]/g, '\\$&')
}

function imageContentType(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg'
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return 'image/gif'
  if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) return 'image/webp'
  return 'image/png'
}
