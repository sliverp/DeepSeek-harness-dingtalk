/** Official DingTalk Stream channel bundle for DeepSeek Harness. */

import type { Context } from '@deepseek-ai/cordis'
import { DingTalkHarnessBridge } from './bridge.js'
import { Config, type Config as DingTalkConfig } from './config.js'

export const name = 'deepseek-harness-dingtalk'
export const inject = [
  'agentDefaultModel',
  'agentPresets',
  'agents',
  'approval',
  'attachments',
  'commands',
  'credentials',
  'llm',
  'sessionPersistence',
]
export { DingTalkApiClient } from './api.js'
export { DingTalkApprovalRegistry, formatApprovalPrompt, parseApprovalCommand } from './approvals.js'
export type { ApprovalCommand, ResolvedApproval } from './approvals.js'
export { DingTalkHarnessBridge }
export { Config }
export type { DingTalkConfig as ConfigType }
export { detectImageMediaType, extractMessage, inboundContent } from './inbound.js'
export { collectOutboundFiles } from './outbound-files.js'
export type { OutboundFile, OutboundFileCollection } from './outbound-files.js'
export { DingTalkStreamClient } from './stream.js'
export { parseDingTalkMessage } from './types.js'
export { baseSessionIdOf, newSessionIdFor, SeenMessageIds, sessionIdFor, truncateText, withTimeout } from './util.js'

interface DingTalkBridgeLifecycle {
  start(): Promise<void>
  stop(): Promise<void>
}

/** Mount DingTalk Stream in the background and tie teardown to Cordis. */
export function mountBridge(ctx: Context, bridge: DingTalkBridgeLifecycle): void {
  const log = ctx.logger('deepseek-harness-dingtalk')
  ctx.effect(() => {
    const startup = Promise.resolve().then(() => bridge.start()).catch(async (error: unknown) => {
      await Promise.allSettled([bridge.stop()])
      log.warn('DingTalk channel remains offline: %s. Harness startup is unaffected.', String(error))
    })
    return async () => {
      await startup
      await bridge.stop()
    }
  }, 'deepseek-harness-dingtalk.stream')
}

/** Create and mount DingTalk Stream without awaiting external authentication. */
export function apply(ctx: Context, config: DingTalkConfig): void {
  const bridge = new DingTalkHarnessBridge(ctx, config)
  mountBridge(ctx, bridge)
}

export default { name, inject, Config, apply }
