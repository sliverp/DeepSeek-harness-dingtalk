import * as z from '@deepseek-ai/schemastery';
import z__default from '@deepseek-ai/schemastery';
import { Context } from '@deepseek-ai/cordis';
import { ImageMediaType } from '@deepseek-ai/dsh-attachment';
import { ContentBlock } from '@deepseek-ai/dsh-llm';

/** Access policy for DingTalk direct or group conversations. */
type AccessMode = 'open' | 'allowlist' | 'disabled';
/** How inbound DingTalk images are presented to the selected Harness model. */
type ImageInputMode = 'auto' | 'always' | 'never';
/** DingTalk Stream channel configuration. */
interface Config {
    clientId: string;
    clientSecretRef: string;
    accountId: string;
    cwd: string;
    debug: boolean;
    singlePolicy: AccessMode;
    singleAllowFrom: string[];
    groupPolicy: AccessMode;
    groupAllowChats: string[];
    imageInputMode: ImageInputMode;
    responseTimeoutMs: number;
    apiTimeoutMs: number;
    mediaDownloadTimeoutMs: number;
    sendTimeoutMs: number;
    handshakeTimeoutMs: number;
    sendRetries: number;
    maxReplyChars: number;
    maxReplyImages: number;
    maxOutboundImageBytes: number;
    maxInFlightMessages: number;
    maxSeenMessageIds: number;
    systemPrompt: string;
}
/** Runtime-validated plugin configuration. */
declare const Config: z__default<Config>;

/** DingTalk HTTP operations for webhook replies and media transfer. */
interface DingTalkApiPort {
    sendText(sessionWebhook: string, text: string): Promise<void>;
    sendImage(sessionWebhook: string, data: Uint8Array, fileName?: string): Promise<void>;
    downloadImage(downloadCode: string): Promise<Buffer>;
}
/** Official DingTalk OAuth, robot file, OAPI media, and session-webhook client. */
declare class DingTalkApiClient implements DingTalkApiPort {
    private readonly clientId;
    private readonly clientSecret;
    private readonly config;
    private readonly fetchImpl;
    private apiToken;
    private oapiToken;
    constructor(clientId: string, clientSecret: string, config: Pick<Config, 'apiTimeoutMs' | 'mediaDownloadTimeoutMs' | 'sendTimeoutMs' | 'sendRetries' | 'maxOutboundImageBytes'>, fetchImpl?: typeof fetch);
    sendText(sessionWebhook: string, text: string): Promise<void>;
    sendImage(sessionWebhook: string, data: Uint8Array, fileName?: string): Promise<void>;
    downloadImage(downloadCode: string): Promise<Buffer>;
    private sendWebhook;
    private uploadImage;
    private getApiToken;
    private getOapiToken;
    private requestJson;
}

/** DingTalk Stream robot callback fields used by this channel. */
interface DingTalkMessage {
    msgId: string;
    msgtype: string;
    conversationId: string;
    conversationType: '1' | '2' | string;
    conversationTitle?: string;
    senderStaffId?: string;
    senderId?: string;
    senderNick?: string;
    sessionWebhook: string;
    robotCode?: string;
    text?: {
        content?: string;
        isReplyMsg?: boolean;
        repliedMsg?: unknown;
    };
    content?: unknown;
    richText?: {
        richTextList?: unknown[];
    };
}
/** Parse and minimally validate one untrusted Stream callback body. */
declare function parseDingTalkMessage(value: string): DingTalkMessage;

/** Stream connection used by the bridge and deterministic tests. */
interface DingTalkStreamPort {
    connect(handler: (message: DingTalkMessage) => Promise<void>): Promise<void>;
    disconnect(): Promise<void>;
}
/** Injectable production Stream client factory. */
type DingTalkStreamFactory = (clientId: string, clientSecret: string, config: Config) => DingTalkStreamPort;
/** Official dingtalk-stream client with immediate callback acknowledgement. */
declare class DingTalkStreamClient implements DingTalkStreamPort {
    private readonly client;
    private handler;
    private stopped;
    private readonly handshakeTimeoutMs;
    constructor(clientId: string, clientSecret: string, config: Pick<Config, 'debug' | 'handshakeTimeoutMs'>);
    /** Register the robot topic before authenticating and opening the socket. */
    connect(handler: (message: DingTalkMessage) => Promise<void>): Promise<void>;
    /** Stop automatic reconnection and close the Stream socket. */
    disconnect(): Promise<void>;
    private onCallback;
    private waitForConnected;
}

/** Live DingTalk Stream bridge backed by the official SDK and webhook API. */
declare class DingTalkHarnessBridge {
    private readonly ctx;
    private readonly config;
    private readonly streamFactory;
    private readonly apiFactory;
    private readonly log;
    private readonly seen;
    private readonly inFlight;
    private stream;
    private api;
    private conversations;
    private stopping;
    constructor(ctx: Context, config: Config, streamFactory?: DingTalkStreamFactory, apiFactory?: (clientId: string, secret: string, config: Config) => DingTalkApiPort);
    /** Resolve the managed secret, authenticate, and open DingTalk Stream. */
    start(): Promise<void>;
    /** Stop event intake, settle owned messages, and close the Stream socket. */
    stop(): Promise<void>;
    private trackMessage;
    private handleMessage;
    private allowed;
    private sendReply;
    private resolveSecret;
    private requireApi;
    private requireConversations;
}

/** Build durable DSH content blocks from a DingTalk callback. */
declare function inboundContent(ctx: Context, config: Config, api: DingTalkApiPort, message: DingTalkMessage, includeImages?: boolean): Promise<ContentBlock[]>;
/** Extract model-visible text and picture download codes from known DingTalk message types. */
declare function extractMessage(message: DingTalkMessage): {
    text: string;
    imageDownloadCodes: string[];
};
/** Detect image formats accepted by Harness attachments from magic bytes. */
declare function detectImageMediaType(data: Uint8Array): ImageMediaType;

/** Deterministic, non-identifying DSH session id for one DingTalk conversation. */
declare function sessionIdFor(accountId: string, message: Pick<DingTalkMessage, 'conversationType' | 'conversationId' | 'senderStaffId' | 'senderId'>): string;
/** Bound Unicode text without splitting a code point. */
declare function truncateText(text: string, maxChars: number, suffix?: string): string;
/** Promise timeout with a stable caller-facing label. */
declare function withTimeout<T>(task: Promise<T>, timeoutMs: number, label: string): Promise<T>;
/** Bounded duplicate detector for protocol and business message ids. */
declare class SeenMessageIds {
    private readonly maxEntries;
    private readonly values;
    constructor(maxEntries: number);
    /** Return true for a duplicate; otherwise remember the id. */
    hasOrAdd(id: string): boolean;
}

declare const name = "deepseek-harness-dingtalk";
declare const inject: string[];

/** Mount DingTalk Stream and tie teardown to Cordis. */
declare function apply(ctx: Context, config: Config): Promise<void>;
declare const _default: {
    name: string;
    inject: string[];
    Config: z.default<Config>;
    apply: typeof apply;
};

export { Config, Config as ConfigType, DingTalkApiClient, DingTalkHarnessBridge, DingTalkStreamClient, SeenMessageIds, apply, _default as default, detectImageMediaType, extractMessage, inboundContent, inject, name, parseDingTalkMessage, sessionIdFor, truncateText, withTimeout };
