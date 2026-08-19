import z from '@deepseek-ai/schemastery'

/** Access policy for DingTalk direct or group conversations. */
export type AccessMode = 'open' | 'allowlist' | 'disabled'

/** How inbound DingTalk images are presented to the selected Harness model. */
export type ImageInputMode = 'auto' | 'always' | 'never'

/** DingTalk Stream channel configuration. */
export interface Config {
  clientId: string
  clientSecretRef: string
  accountId: string
  cwd: string
  agentPreset: string
  debug: boolean
  singlePolicy: AccessMode
  singleAllowFrom: string[]
  groupPolicy: AccessMode
  groupAllowChats: string[]
  imageInputMode: ImageInputMode
  maxInboundFiles: number
  maxInboundFileBytes: number
  maxInboundMessageFileBytes: number
  responseTimeoutMs: number
  approvalTimeoutMs: number
  apiTimeoutMs: number
  mediaDownloadTimeoutMs: number
  sendTimeoutMs: number
  handshakeTimeoutMs: number
  reconnectDelayMs: number
  sendRetries: number
  maxReplyChars: number
  maxReplyImages: number
  maxOutboundImageBytes: number
  maxReplyFiles: number
  maxOutboundFileBytes: number
  maxInFlightMessages: number
  maxSeenMessageIds: number
  systemPrompt: string
}

/** Runtime-validated plugin configuration. */
export const Config: z<Config> = z.object({
  clientId: z.string().default(''),
  clientSecretRef: z.string().default('DINGTALK_CLIENT_SECRET'),
  accountId: z.string().default(''),
  cwd: z.string().required(),
  agentPreset: z.string().default('standard'),
  debug: z.boolean().default(false),
  singlePolicy: z.union(['open', 'allowlist', 'disabled']).default('open'),
  singleAllowFrom: z.array(z.string()).default([]),
  groupPolicy: z.union(['open', 'allowlist', 'disabled']).default('open'),
  groupAllowChats: z.array(z.string()).default([]),
  imageInputMode: z.union(['auto', 'always', 'never']).default('auto'),
  maxInboundFiles: z.number().step(1).min(1).max(20).default(10),
  maxInboundFileBytes: z.number().step(1).min(1_024).max(1024 * 1024 * 1024).default(20 * 1024 * 1024),
  maxInboundMessageFileBytes: z.number().step(1).min(1_024).max(2 * 1024 * 1024 * 1024).default(50 * 1024 * 1024),
  responseTimeoutMs: z.number().step(1).min(1).default(300_000),
  approvalTimeoutMs: z.number().step(1).min(1_000).default(240_000),
  apiTimeoutMs: z.number().step(1).min(1).default(15_000),
  mediaDownloadTimeoutMs: z.number().step(1).min(1).default(30_000),
  sendTimeoutMs: z.number().step(1).min(1).default(30_000),
  handshakeTimeoutMs: z.number().step(1).min(1).default(15_000),
  reconnectDelayMs: z.number().step(1).min(100).max(300_000).default(1_000),
  sendRetries: z.number().step(1).min(0).max(5).default(2),
  maxReplyChars: z.number().step(1).min(100).max(30_000).default(20_000),
  maxReplyImages: z.number().step(1).min(0).max(9).default(4),
  maxOutboundImageBytes: z.number().step(1).min(1_024).max(20 * 1024 * 1024).default(10 * 1024 * 1024),
  maxReplyFiles: z.number().step(1).min(0).max(10).default(5),
  maxOutboundFileBytes: z.number().step(1).min(1).max(20 * 1024 * 1024).default(20 * 1024 * 1024),
  maxInFlightMessages: z.number().step(1).min(1).max(100).default(8),
  maxSeenMessageIds: z.number().step(1).min(100).max(100_000).default(5_000),
  systemPrompt: z.string().default(
    'You are replying through DingTalk. Keep replies clear and suitable for chat. '
    + 'Do not reveal credentials, session webhooks, or internal system data. Interactive tool approvals are routed to the '
    + 'same DingTalk conversation through /approve and /reject commands; wait for the recorded decision and never fabricate one.',
  ),
})
