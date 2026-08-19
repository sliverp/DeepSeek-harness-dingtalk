import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.js'

describe('DingTalk configuration', () => {
  it('defaults a missing Client ID to an inactive channel configuration', () => {
    const config = Config({ cwd: '/tmp/dingtalk-test' } as never)
    expect(config.clientId).toBe('')
    expect(config.clientSecretRef).toBe('DINGTALK_CLIENT_SECRET')
    expect(config.reconnectDelayMs).toBe(1_000)
  })
})
