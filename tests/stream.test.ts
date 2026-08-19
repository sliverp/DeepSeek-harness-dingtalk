import { afterEach, describe, expect, it, vi } from 'vitest'
import { DingTalkStreamClient } from '../src/stream.js'

afterEach(() => vi.useRealTimers())

describe('DingTalkStreamClient reconnect supervision', () => {
  it('disables SDK auto-reconnect and contains repeated endpoint failures', async () => {
    vi.useFakeTimers()
    const endpointUnavailable = new Error('getaddrinfo ENOTFOUND api.dingtalk.com')
    const outcomes: Array<'connected' | Error> = ['connected', endpointUnavailable, 'connected']
    const client = {
      connected: false,
      connect: vi.fn(async () => {
        const outcome = outcomes.shift()
        if (outcome instanceof Error) throw outcome
        client.connected = true
      }),
      disconnect: vi.fn(() => { client.connected = false }),
      registerCallbackListener: vi.fn(),
      socketCallBackResponse: vi.fn(),
    }
    let sdkOptions: { autoReconnect: boolean } | undefined
    const reportReconnectError = vi.fn(() => { throw new Error('logger failed') })
    const stream = new DingTalkStreamClient(
      'ding-client',
      'secret',
      { debug: false, handshakeTimeoutMs: 1_000, reconnectDelayMs: 100 },
      reportReconnectError,
      options => {
        sdkOptions = options
        return client
      },
    )

    await stream.connect(async () => undefined)
    expect(sdkOptions?.autoReconnect).toBe(false)
    client.connected = false

    await vi.advanceTimersByTimeAsync(100)
    expect(reportReconnectError).toHaveBeenCalledWith(endpointUnavailable)
    expect(client.connect).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(100)
    expect(client.connect).toHaveBeenCalledTimes(3)
    expect(client.connected).toBe(true)

    await stream.disconnect()
    expect(client.connected).toBe(false)
  })
})
