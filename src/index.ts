/** Official DingTalk Stream channel bundle for DeepSeek Harness. */

import type { Context } from '@deepseek-ai/cordis'
import { DingTalkHarnessBridge } from './bridge.js'
import { Config, type Config as DingTalkConfig } from './config.js'

export const name = 'deepseek-harness-dingtalk'
export const inject = [
  'agentDefaultModel',
  'agentPresets',
  'agents',
  'attachments',
  'commands',
  'credentials',
  'llm',
  'sessionPersistence',
]
export { DingTalkApiClient } from './api.js'
export { DingTalkHarnessBridge }
export { Config }
export type { DingTalkConfig as ConfigType }
export { detectImageMediaType, extractMessage, inboundContent } from './inbound.js'
export { collectOutboundFiles } from './outbound-files.js'
export type { OutboundFile, OutboundFileCollection } from './outbound-files.js'
export { DingTalkStreamClient } from './stream.js'
export { parseDingTalkMessage } from './types.js'
export { baseSessionIdOf, newSessionIdFor, SeenMessageIds, sessionIdFor, truncateText, withTimeout } from './util.js'

/** Mount DingTalk Stream and tie teardown to Cordis. */
export async function apply(ctx: Context, config: DingTalkConfig): Promise<void> {
  const bridge = new DingTalkHarnessBridge(ctx, config)
  await ctx.effect(async function* () {
    yield async () => bridge.stop()
    await bridge.start()
  }, 'deepseek-harness-dingtalk.stream')
}

export default { name, inject, Config, apply }
