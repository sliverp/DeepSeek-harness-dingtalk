import type { Config } from '../src/config.js'
import type { DingTalkMessage } from '../src/types.js'

/** Complete deterministic plugin configuration for tests. */
export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    clientId: 'ding_test_client',
    clientSecretRef: 'DINGTALK_CLIENT_SECRET',
    accountId: '',
    cwd: '/tmp/dingtalk-test',
    agentPreset: 'standard',
    debug: false,
    singlePolicy: 'open',
    singleAllowFrom: [],
    groupPolicy: 'open',
    groupAllowChats: [],
    imageInputMode: 'auto',
    maxInboundFiles: 10,
    maxInboundFileBytes: 20 * 1024 * 1024,
    maxInboundMessageFileBytes: 50 * 1024 * 1024,
    responseTimeoutMs: 1_000,
    approvalTimeoutMs: 500,
    apiTimeoutMs: 1_000,
    mediaDownloadTimeoutMs: 1_000,
    sendTimeoutMs: 1_000,
    handshakeTimeoutMs: 1_000,
    reconnectDelayMs: 100,
    sendRetries: 0,
    maxReplyChars: 20_000,
    maxReplyImages: 4,
    maxOutboundImageBytes: 10 * 1024 * 1024,
    maxReplyFiles: 5,
    maxOutboundFileBytes: 20 * 1024 * 1024,
    maxInFlightMessages: 4,
    maxSeenMessageIds: 100,
    systemPrompt: 'DingTalk test instructions',
    ...overrides,
  }
}

/** DingTalk private-message fixture. */
export function message(text: string, overrides: Partial<DingTalkMessage> = {}): DingTalkMessage {
  return {
    msgId: 'msg-1',
    msgtype: 'text',
    conversationId: 'cid-private-1',
    conversationType: '1',
    senderStaffId: 'staff-1',
    senderId: 'sender-1',
    senderNick: 'Tester',
    sessionWebhook: 'https://api.dingtalk.com/robot/sessionMessages/send?session=one',
    robotCode: 'ding_test_client',
    text: { content: text },
    ...overrides,
  }
}
