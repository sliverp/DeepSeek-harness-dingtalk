import * as z from '@deepseek-ai/schemastery';
import z__default from '@deepseek-ai/schemastery';
import { Context } from '@deepseek-ai/cordis';
import { DWClientDownStream } from 'dingtalk-stream';
import { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval';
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
    agentPreset: string;
    debug: boolean;
    singlePolicy: AccessMode;
    singleAllowFrom: string[];
    groupPolicy: AccessMode;
    groupAllowChats: string[];
    imageInputMode: ImageInputMode;
    maxInboundFiles: number;
    maxInboundFileBytes: number;
    maxInboundMessageFileBytes: number;
    responseTimeoutMs: number;
    approvalTimeoutMs: number;
    apiTimeoutMs: number;
    mediaDownloadTimeoutMs: number;
    sendTimeoutMs: number;
    handshakeTimeoutMs: number;
    reconnectDelayMs: number;
    sendRetries: number;
    maxReplyChars: number;
    maxReplyImages: number;
    maxOutboundImageBytes: number;
    maxReplyFiles: number;
    maxOutboundFileBytes: number;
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
    sendFile(sessionWebhook: string, data: Uint8Array, fileName: string): Promise<void>;
    downloadImage(downloadCode: string): Promise<Buffer>;
    downloadFile(downloadCode: string): Promise<Buffer>;
}
/** Official DingTalk OAuth, robot file, OAPI media, and session-webhook client. */
declare class DingTalkApiClient implements DingTalkApiPort {
    private readonly clientId;
    private readonly clientSecret;
    private readonly config;
    private readonly fetchImpl;
    private apiToken;
    private oapiToken;
    constructor(clientId: string, clientSecret: string, config: Pick<Config, 'apiTimeoutMs' | 'mediaDownloadTimeoutMs' | 'sendTimeoutMs' | 'sendRetries' | 'maxOutboundImageBytes' | 'maxOutboundFileBytes'>, fetchImpl?: typeof fetch);
    sendText(sessionWebhook: string, text: string): Promise<void>;
    sendImage(sessionWebhook: string, data: Uint8Array, fileName?: string): Promise<void>;
    sendFile(sessionWebhook: string, data: Uint8Array, fileName: string): Promise<void>;
    downloadImage(downloadCode: string): Promise<Buffer>;
    downloadFile(downloadCode: string): Promise<Buffer>;
    private sendWebhook;
    private uploadImage;
    private uploadMedia;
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
type DingTalkStreamFactory = (clientId: string, clientSecret: string, config: Config, reportReconnectError?: (error: unknown) => void) => DingTalkStreamPort;
interface DingTalkSdkPort {
    connected: boolean;
    connect(): Promise<void>;
    disconnect(): void;
    registerCallbackListener(topic: string, callback: (value: DWClientDownStream) => void): unknown;
    socketCallBackResponse(messageId: string, result: unknown): void;
}
/** Injectable official-SDK constructor used to verify reconnect containment. */
type DingTalkSdkFactory = (options: {
    clientId: string;
    clientSecret: string;
    debug: boolean;
    keepAlive: boolean;
    autoReconnect: boolean;
}) => DingTalkSdkPort;
/** Official dingtalk-stream client with immediate callback acknowledgement. */
declare class DingTalkStreamClient implements DingTalkStreamPort {
    private readonly reportReconnectError;
    private readonly client;
    private handler;
    private stopped;
    private readonly handshakeTimeoutMs;
    private readonly reconnectDelayMs;
    private readonly stopController;
    private monitorTask;
    private listenerRegistered;
    constructor(clientId: string, clientSecret: string, config: Pick<Config, 'debug' | 'handshakeTimeoutMs' | 'reconnectDelayMs'>, reportReconnectError?: (error: unknown) => void, clientFactory?: DingTalkSdkFactory);
    /** Register the robot topic before authenticating and opening the socket. */
    connect(handler: (message: DingTalkMessage) => Promise<void>): Promise<void>;
    /** Stop automatic reconnection and close the Stream socket. */
    disconnect(): Promise<void>;
    private onCallback;
    private connectOnce;
    private monitorConnection;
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
    private requireApi;
    private requireConversations;
}

/** A one-shot approval decision sent from a DingTalk conversation. */
interface ApprovalCommand {
    code: string;
    outcome: Extract<ApprovalOutcome, 'allowed-once' | 'rejected'>;
}
/** The pending request resolved by an approval command. */
interface ResolvedApproval {
    code: string;
    outcome: ApprovalCommand['outcome'];
    toolName: string;
}
/** Parse approval and rejection commands without forwarding malformed decisions to the model. */
declare function parseApprovalCommand(text: string): ApprovalCommand | 'invalid' | undefined;
/** Owns requester-bound, expiring approval decisions for the DingTalk channel. */
declare class DingTalkApprovalRegistry {
    private readonly timeoutMs;
    private readonly pending;
    constructor(timeoutMs: number);
    /** Send one approval prompt and await its single decision. */
    request(conversationId: string, request: ApprovalRequest, sendPrompt: (text: string) => Promise<void>): Promise<ApprovalOutcome>;
    /** Decide only a request originating from the same DingTalk conversation. */
    decide(conversationId: string, command: ApprovalCommand): ResolvedApproval | undefined;
    /** Cancel every pending request for one conversation. */
    cancelConversation(conversationId: string): boolean;
    /** Cancel every pending request during channel teardown. */
    cancelAll(): void;
    private createCode;
}
/** Render the structured tool call associated with one Harness approval request. */
declare function formatApprovalPrompt(request: ApprovalRequest, code: string, timeoutMs: number): string;

interface DingTalkInboundFile {
    downloadCode: string;
    fileName: string;
}
interface ExtractedDingTalkMessage {
    text: string;
    imageDownloadCodes: string[];
    files: DingTalkInboundFile[];
}
/** Build durable DSH content blocks from a DingTalk callback. */
declare function inboundContent(ctx: Context, config: Config, api: DingTalkApiPort, message: DingTalkMessage, includeImages?: boolean, workspaceCwd?: string): Promise<ContentBlock[]>;
/** Extract model-visible text plus downloadable image and file resources. */
declare function extractMessage(message: DingTalkMessage): ExtractedDingTalkMessage;
/** Detect image formats accepted by Harness attachments from magic bytes. */
declare function detectImageMediaType(data: Uint8Array): ImageMediaType;

/** One workspace file materialized for a DingTalk upload. */
interface OutboundFile {
    data: Uint8Array;
    name: string;
}
interface OutboundFileCollection {
    files: OutboundFile[];
    warnings: string[];
}
/**
 * Resolve final-answer file links into bounded bytes that can be uploaded by DingTalk.
 * Only regular files whose canonical path remains inside the Agent workspace pass.
 */
declare function collectOutboundFiles(text: string, cwd: string, maxFiles: number, maxFileBytes: number): Promise<OutboundFileCollection>;

/** Deterministic, non-identifying DSH session id for one DingTalk conversation. */
declare function sessionIdFor(accountId: string, message: Pick<DingTalkMessage, 'conversationType' | 'conversationId' | 'senderStaffId' | 'senderId'>): string;
/** Return the deterministic base id for current-version DingTalk sessions. */
declare function baseSessionIdOf(id: string): string | undefined;
/** Create a collision-resistant successor while retaining the deterministic base. */
declare function newSessionIdFor(baseId: string): string;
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

interface DingTalkBridgeLifecycle {
    start(): Promise<void>;
    stop(): Promise<void>;
}
/** Mount DingTalk Stream in the background and tie teardown to Cordis. */
declare function mountBridge(ctx: Context, bridge: DingTalkBridgeLifecycle): void;
/** Create and mount DingTalk Stream without awaiting external authentication. */
declare function apply(ctx: Context, config: Config): void;
declare const _default: {
    name: string;
    inject: string[];
    Config: z.default<Config>;
    apply: typeof apply;
};

export { type ApprovalCommand, Config, Config as ConfigType, DingTalkApiClient, DingTalkApprovalRegistry, DingTalkHarnessBridge, DingTalkStreamClient, type OutboundFile, type OutboundFileCollection, type ResolvedApproval, SeenMessageIds, apply, baseSessionIdOf, collectOutboundFiles, _default as default, detectImageMediaType, extractMessage, formatApprovalPrompt, inboundContent, inject, mountBridge, name, newSessionIdFor, parseApprovalCommand, parseDingTalkMessage, sessionIdFor, truncateText, withTimeout };
