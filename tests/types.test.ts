import { describe, expect, it } from 'vitest'
import { parseDingTalkMessage } from '../src/types.js'
import { message } from './fixtures.js'

describe('parseDingTalkMessage', () => {
  it('accepts required Stream robot fields', () => {
    const parsed = parseDingTalkMessage(JSON.stringify(message('hello')))
    expect(parsed.text?.content).toBe('hello')
    expect(parsed.sessionWebhook).toMatch(/^https:/)
  })

  it('rejects invalid JSON and missing identities', () => {
    expect(() => parseDingTalkMessage('{')).toThrow('valid JSON')
    expect(() => parseDingTalkMessage('{}')).toThrow('msgId')
  })

  it('rejects non-HTTPS session webhooks', () => {
    expect(() => parseDingTalkMessage(JSON.stringify(message('hello', { sessionWebhook: 'http://localhost/reply' }))))
      .toThrow('HTTPS')
  })
})
