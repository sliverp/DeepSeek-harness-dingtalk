import { DWClient, TOPIC_ROBOT, type DWClientDownStream } from 'dingtalk-stream'
import type { Config } from './config.js'
import { parseDingTalkMessage, type DingTalkMessage } from './types.js'
import { withTimeout } from './util.js'

/** Stream connection used by the bridge and deterministic tests. */
export interface DingTalkStreamPort {
  connect(handler: (message: DingTalkMessage) => Promise<void>): Promise<void>
  disconnect(): Promise<void>
}

/** Injectable production Stream client factory. */
export type DingTalkStreamFactory = (
  clientId: string,
  clientSecret: string,
  config: Config,
  reportReconnectError?: (error: unknown) => void,
) => DingTalkStreamPort

interface DingTalkSdkPort {
  connected: boolean
  connect(): Promise<void>
  disconnect(): void
  registerCallbackListener(topic: string, callback: (value: DWClientDownStream) => void): unknown
  socketCallBackResponse(messageId: string, result: unknown): void
}

/** Injectable official-SDK constructor used to verify reconnect containment. */
export type DingTalkSdkFactory = (options: {
  clientId: string
  clientSecret: string
  debug: boolean
  keepAlive: boolean
  autoReconnect: boolean
}) => DingTalkSdkPort

/** Official dingtalk-stream client with immediate callback acknowledgement. */
export class DingTalkStreamClient implements DingTalkStreamPort {
  private readonly client: DingTalkSdkPort
  private handler: ((message: DingTalkMessage) => Promise<void>) | undefined
  private stopped = false
  private readonly handshakeTimeoutMs: number
  private readonly reconnectDelayMs: number
  private readonly stopController = new AbortController()
  private monitorTask: Promise<void> | undefined
  private listenerRegistered = false

  constructor(
    clientId: string,
    clientSecret: string,
    config: Pick<Config, 'debug' | 'handshakeTimeoutMs' | 'reconnectDelayMs'>,
    private readonly reportReconnectError: (error: unknown) => void = () => undefined,
    clientFactory: DingTalkSdkFactory = options => new DWClient(options as ConstructorParameters<typeof DWClient>[0]),
  ) {
    this.handshakeTimeoutMs = config.handshakeTimeoutMs
    this.reconnectDelayMs = config.reconnectDelayMs
    this.client = clientFactory({
      clientId,
      clientSecret,
      debug: config.debug,
      keepAlive: true,
      autoReconnect: false,
    })
  }

  /** Register the robot topic before authenticating and opening the socket. */
  async connect(handler: (message: DingTalkMessage) => Promise<void>): Promise<void> {
    if (this.stopped) throw new Error('DingTalk Stream client has stopped')
    this.handler = handler
    if (!this.listenerRegistered) {
      this.client.registerCallbackListener(TOPIC_ROBOT, callback => this.onCallback(callback))
      this.listenerRegistered = true
    }
    await this.connectOnce()
    this.monitorTask ??= this.monitorConnection()
  }

  /** Stop automatic reconnection and close the Stream socket. */
  async disconnect(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.stopController.abort()
    this.client.disconnect()
    if (this.monitorTask !== undefined) await Promise.allSettled([this.monitorTask])
    if (this.client.connected) this.client.disconnect()
  }

  private onCallback(callback: DWClientDownStream): void {
    const messageId = callback.headers?.messageId
    if (messageId) this.client.socketCallBackResponse(messageId, { success: true })
    if (this.stopped || this.handler === undefined) return
    let message: DingTalkMessage
    try {
      message = parseDingTalkMessage(callback.data)
    } catch {
      return
    }
    void this.handler(message)
  }

  private async connectOnce(): Promise<void> {
    const attempt = Promise.resolve().then(() => this.client.connect())
    void attempt.then(
      () => {
        if (this.stopped) this.client.disconnect()
      },
      () => undefined,
    )
    await withTimeout(attempt, this.handshakeTimeoutMs, 'DingTalk Stream endpoint discovery')
    await this.waitForConnected()
    if (this.stopped) {
      this.client.disconnect()
      throw new Error('DingTalk Stream client stopped during connection')
    }
  }

  private async monitorConnection(): Promise<void> {
    while (await waitForDelay(this.reconnectDelayMs, this.stopController.signal)) {
      if (this.stopped) return
      if (this.client.connected) continue
      this.client.disconnect()
      if (this.stopped) return
      try {
        await this.connectOnce()
      } catch (error) {
        if (this.stopped) return
        try {
          this.reportReconnectError(error)
        } catch {
          // A diagnostic callback cannot terminate Stream supervision.
        }
      }
    }
  }

  private async waitForConnected(): Promise<void> {
    const deadline = Date.now() + this.handshakeTimeoutMs
    while (!this.client.connected && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    if (!this.client.connected) {
      this.client.disconnect()
      throw new Error(`DingTalk Stream handshake timed out after ${this.handshakeTimeoutMs}ms`)
    }
  }
}

function waitForDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    const finish = (elapsed: boolean): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve(elapsed)
    }
    const abort = (): void => finish(false)
    const timer = setTimeout(() => finish(true), ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}
