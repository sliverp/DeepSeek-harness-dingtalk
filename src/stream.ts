import { DWClient, TOPIC_ROBOT, type DWClientDownStream } from 'dingtalk-stream'
import type { Config } from './config.js'
import { parseDingTalkMessage, type DingTalkMessage } from './types.js'

/** Stream connection used by the bridge and deterministic tests. */
export interface DingTalkStreamPort {
  connect(handler: (message: DingTalkMessage) => Promise<void>): Promise<void>
  disconnect(): Promise<void>
}

/** Injectable production Stream client factory. */
export type DingTalkStreamFactory = (clientId: string, clientSecret: string, config: Config) => DingTalkStreamPort

/** Official dingtalk-stream client with immediate callback acknowledgement. */
export class DingTalkStreamClient implements DingTalkStreamPort {
  private readonly client: DWClient
  private handler: ((message: DingTalkMessage) => Promise<void>) | undefined
  private stopped = false
  private readonly handshakeTimeoutMs: number

  constructor(clientId: string, clientSecret: string, config: Pick<Config, 'debug' | 'handshakeTimeoutMs'>) {
    this.handshakeTimeoutMs = config.handshakeTimeoutMs
    this.client = new DWClient({
      clientId,
      clientSecret,
      debug: config.debug,
      keepAlive: true,
      autoReconnect: true,
    } as ConstructorParameters<typeof DWClient>[0])
  }

  /** Register the robot topic before authenticating and opening the socket. */
  async connect(handler: (message: DingTalkMessage) => Promise<void>): Promise<void> {
    this.handler = handler
    this.client.registerCallbackListener(TOPIC_ROBOT, callback => this.onCallback(callback))
    await this.client.connect()
    await this.waitForConnected()
  }

  /** Stop automatic reconnection and close the Stream socket. */
  async disconnect(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.client.disconnect()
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
