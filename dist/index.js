// src/bridge.ts
import { isAbsolute } from "path";
import { credentialRef } from "@deepseek-ai/dsh-credentials";

// src/api.ts
var API_BASE = "https://api.dingtalk.com";
var OAPI_BASE = "https://oapi.dingtalk.com";
var DingTalkApiClient = class {
  constructor(clientId, clientSecret, config, fetchImpl = fetch) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.config = config;
    this.fetchImpl = fetchImpl;
  }
  clientId;
  clientSecret;
  config;
  fetchImpl;
  apiToken;
  oapiToken;
  async sendText(sessionWebhook, text) {
    await this.sendWebhook(sessionWebhook, { msgtype: "text", text: { content: text } });
  }
  async sendImage(sessionWebhook, data, fileName = "dingtalk-image.png") {
    if (data.byteLength > this.config.maxOutboundImageBytes) {
      throw new Error(`DingTalk outbound image exceeds the ${this.config.maxOutboundImageBytes}-byte limit`);
    }
    const mediaUrl = await this.uploadImage(data, fileName);
    await this.sendWebhook(sessionWebhook, {
      msgtype: "markdown",
      markdown: { title: fileName, text: `![${escapeMarkdown(fileName)}](${mediaUrl})` }
    });
  }
  async downloadImage(downloadCode) {
    const token = await this.getApiToken();
    const response = await this.requestJson(`${API_BASE}/v1.0/robot/messageFiles/download`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-acs-dingtalk-access-token": token
      },
      body: JSON.stringify({ downloadCode, robotCode: this.clientId })
    }, this.config.apiTimeoutMs, "DingTalk image URL");
    const url = requiredHttpsUrl(response.downloadUrl, "DingTalk image download URL");
    const downloaded = await fetchWithTimeout(this.fetchImpl, url, { method: "GET" }, this.config.mediaDownloadTimeoutMs);
    if (!downloaded.ok) throw new Error(`DingTalk image download failed with HTTP ${downloaded.status}`);
    return Buffer.from(await downloaded.arrayBuffer());
  }
  async sendWebhook(sessionWebhook, body) {
    const url = requiredHttpsUrl(sessionWebhook, "DingTalk session webhook");
    let lastError;
    for (let attempt = 0; attempt <= this.config.sendRetries; attempt += 1) {
      try {
        const token = await this.getApiToken();
        const response = await fetchWithTimeout(this.fetchImpl, url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-acs-dingtalk-access-token": token
          },
          body: JSON.stringify(body)
        }, this.config.sendTimeoutMs);
        if (!response.ok) throw new Error(`DingTalk webhook send failed with HTTP ${response.status}`);
        const result = await parseJsonResponse(response, "DingTalk webhook send");
        if (result.errcode !== void 0 && result.errcode !== 0) throw new Error(`DingTalk webhook returned errcode ${result.errcode}`);
        if (result.code && result.code !== "0") throw new Error(`DingTalk webhook returned code ${result.code}`);
        return;
      } catch (error) {
        lastError = error;
        if (attempt < this.config.sendRetries) await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    throw lastError;
  }
  async uploadImage(data, fileName) {
    const token = await this.getOapiToken();
    const url = new URL(`${OAPI_BASE}/media/upload`);
    url.searchParams.set("access_token", token);
    url.searchParams.set("type", "image");
    const form = new FormData();
    form.append("media", new Blob([new Uint8Array(data)], { type: imageContentType(data) }), safeFileName(fileName));
    const result = await this.requestJson(url.toString(), { method: "POST", body: form }, this.config.sendTimeoutMs, "DingTalk image upload");
    if (result.errcode !== 0 || !result.media_id?.trim()) {
      throw new Error(`DingTalk image upload failed: ${result.errmsg || `errcode ${String(result.errcode)}`}`);
    }
    const mediaId = result.media_id.trim().replace(/^@/, "");
    return `https://down.dingtalk.com/media/${encodeURIComponent(mediaId)}`;
  }
  async getApiToken() {
    const now = Date.now();
    if (this.apiToken !== void 0 && this.apiToken.expiresAt > now + 6e4) return this.apiToken.value;
    const response = await this.requestJson(`${API_BASE}/v1.0/oauth2/accessToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appKey: this.clientId, appSecret: this.clientSecret })
    }, this.config.apiTimeoutMs, "DingTalk API token");
    const value = response.accessToken?.trim();
    if (!value) throw new Error("DingTalk API token response has no accessToken");
    this.apiToken = { value, expiresAt: now + Math.max(60, Number(response.expireIn ?? 7200)) * 1e3 };
    return value;
  }
  async getOapiToken() {
    const now = Date.now();
    if (this.oapiToken !== void 0 && this.oapiToken.expiresAt > now + 6e4) return this.oapiToken.value;
    const url = new URL(`${OAPI_BASE}/gettoken`);
    url.searchParams.set("appkey", this.clientId);
    url.searchParams.set("appsecret", this.clientSecret);
    const response = await this.requestJson(url.toString(), { method: "GET" }, this.config.apiTimeoutMs, "DingTalk OAPI token");
    const value = response.access_token?.trim();
    if (response.errcode !== 0 || !value) throw new Error(`DingTalk OAPI token failed: ${response.errmsg || String(response.errcode)}`);
    this.oapiToken = { value, expiresAt: now + Math.max(60, Number(response.expires_in ?? 7200)) * 1e3 };
    return value;
  }
  async requestJson(url, init, timeoutMs, label) {
    const response = await fetchWithTimeout(this.fetchImpl, url, init, timeoutMs);
    if (!response.ok) throw new Error(`${label} failed with HTTP ${response.status}`);
    return parseJsonResponse(response, label);
  }
};
async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
async function parseJsonResponse(response, label) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}
function requiredHttpsUrl(value, label) {
  if (!value?.trim()) throw new Error(`${label} is missing`);
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error(`${label} must use HTTPS`);
  return url.toString();
}
function safeFileName(value) {
  const normalized = value.trim().replace(/[\\/\0\r\n]/g, "_");
  return normalized || "dingtalk-image.png";
}
function escapeMarkdown(value) {
  return value.replace(/[\[\]()]/g, "\\$&");
}
function imageContentType(data) {
  if (data[0] === 255 && data[1] === 216) return "image/jpeg";
  if (data[0] === 71 && data[1] === 73 && data[2] === 70) return "image/gif";
  if (data[0] === 82 && data[1] === 73 && data[2] === 70 && data[3] === 70) return "image/webp";
  return "image/png";
}

// src/conversations.ts
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";

// src/inbound.ts
async function inboundContent(ctx, config, api, message, includeImages = true) {
  const extracted = extractMessage(message);
  const scope = message.conversationType === "1" ? "DingTalk private chat" : "DingTalk group";
  const sender = message.senderStaffId || message.senderId || "unknown";
  const textParts = [`[${scope} message from DingTalk user ${shortId(sender)}]`];
  if (extracted.text) textParts.push(extracted.text);
  const images = [];
  let totalBytes = 0;
  for (const code of extracted.imageDownloadCodes.slice(0, ctx.attachments.imageLimits.maxImagesPerMessage)) {
    const remaining = ctx.attachments.imageLimits.maxMessageImageBytes - totalBytes;
    const maxBytes = Math.min(ctx.attachments.imageLimits.maxImageBytes, remaining);
    if (maxBytes <= 0) break;
    const data = await api.downloadImage(code);
    if (data.byteLength > maxBytes) throw new Error(`DingTalk image exceeds the ${maxBytes}-byte attachment limit`);
    const mediaType = detectImageMediaType(data);
    const ref = await ctx.attachments.saveImage({ data, mediaType });
    totalBytes += ref.bytes;
    if (includeImages) {
      images.push({ type: "image", attachment: ref });
    } else {
      textParts.push(`[DingTalk image stored as Harness attachment ${String(ref.attachmentId)}; the selected model is text-only.]`);
    }
  }
  if (!extracted.text && images.length === 0 && extracted.imageDownloadCodes.length === 0) {
    textParts.push(`[Unsupported DingTalk message type: ${message.msgtype}]`);
  }
  return [{ type: "text", text: textParts.join("\n") }, ...images];
}
function extractMessage(message) {
  const content = contentObject(message.content);
  switch (message.msgtype) {
    case "text":
    case "markdown":
      return { text: message.text?.content?.trim() || "", imageDownloadCodes: [] };
    case "picture":
      return { text: "[\u56FE\u7247]", imageDownloadCodes: stringArray(content.downloadCode) };
    case "richText": {
      const items = Array.isArray(content.richText) ? content.richText : Array.isArray(message.richText?.richTextList) ? message.richText.richTextList : [];
      const text = [];
      const codes = [];
      for (const item of items) {
        if (!isRecord(item)) continue;
        if (typeof item.text === "string" && item.text.trim()) text.push(item.text.trim());
        if (typeof item.downloadCode === "string" && item.downloadCode.trim() && (item.type === void 0 || item.type === "picture")) {
          codes.push(item.downloadCode.trim());
        }
      }
      return { text: text.join("\n") || (codes.length ? "[\u56FE\u7247]" : "[\u5BCC\u6587\u672C\u6D88\u606F]"), imageDownloadCodes: codes };
    }
    case "audio":
      return { text: stringField(content.recognition) || "[\u8BED\u97F3\u6D88\u606F]", imageDownloadCodes: [] };
    case "file":
      return { text: `[\u6587\u4EF6: ${stringField(content.fileName) || "unknown"}]`, imageDownloadCodes: [] };
    case "video":
      return { text: "[\u89C6\u9891]", imageDownloadCodes: [] };
    default:
      return { text: message.text?.content?.trim() || "", imageDownloadCodes: [] };
  }
}
function detectImageMediaType(data) {
  if (startsWith(data, [137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (startsWith(data, [255, 216, 255])) return "image/jpeg";
  if (startsWith(data, [71, 73, 70, 56])) return "image/gif";
  if (startsWith(data, [82, 73, 70, 70]) && data[8] === 87 && data[9] === 69 && data[10] === 66 && data[11] === 80) return "image/webp";
  throw new Error("DingTalk image has an unsupported or unrecognized format");
}
function contentObject(value) {
  if (isRecord(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}
function stringArray(value) {
  return typeof value === "string" && value.trim() ? [value.trim()] : [];
}
function stringField(value) {
  return typeof value === "string" ? value.trim() : "";
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function startsWith(data, prefix) {
  return prefix.every((byte, index) => data[index] === byte);
}
function shortId(value) {
  return value.length <= 8 ? value : value.slice(0, 8);
}

// src/util.ts
import { createHash } from "crypto";
function sessionIdFor(accountId, message) {
  const direct = message.conversationType === "1";
  const peer = direct ? message.senderStaffId || message.senderId || message.conversationId : message.conversationId;
  if (!peer) throw new Error("DingTalk message has no conversation identity");
  const digest = createHash("sha256").update(`${accountId}\0${direct ? "single" : "group"}\0${peer}`).digest("hex").slice(0, 32);
  return `dingtalk-v1-${direct ? "single" : "group"}-${digest}`;
}
function truncateText(text, maxChars, suffix = "\n\n[\u56DE\u590D\u5DF2\u622A\u65AD]") {
  const normalized = text.trim();
  const points = [...normalized];
  if (points.length <= maxChars) return normalized;
  const suffixPoints = [...suffix];
  const available = Math.max(0, maxChars - suffixPoints.length);
  return points.slice(0, available).join("") + (suffixPoints.length <= maxChars ? suffix : "");
}
async function withTimeout(task, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      task,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      })
    ]);
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}
var SeenMessageIds = class {
  constructor(maxEntries) {
    this.maxEntries = maxEntries;
  }
  maxEntries;
  values = /* @__PURE__ */ new Set();
  /** Return true for a duplicate; otherwise remember the id. */
  hasOrAdd(id) {
    if (this.values.has(id)) return true;
    this.values.add(id);
    while (this.values.size > this.maxEntries) {
      const oldest = this.values.values().next().value;
      if (oldest === void 0) break;
      this.values.delete(oldest);
    }
    return false;
  }
};

// src/conversations.ts
var ConversationManager = class {
  constructor(ctx, config) {
    this.ctx = ctx;
    this.config = config;
  }
  ctx;
  config;
  handles = /* @__PURE__ */ new Map();
  creations = /* @__PURE__ */ new Map();
  queues = /* @__PURE__ */ new Map();
  persistedIds = /* @__PURE__ */ new Set();
  /** Snapshot persisted identities before accepting traffic. */
  async initialize() {
    const headers = await this.ctx.sessionPersistence.list();
    this.persistedIds = new Set(headers.map((header) => String(header.id)));
  }
  /** Process one message after earlier work in the same DingTalk conversation. */
  process(message, api) {
    const id = sessionIdFor(this.config.accountId || this.config.clientId, message);
    const previous = this.queues.get(id) ?? Promise.resolve();
    const current = previous.catch(() => void 0).then(() => this.processNow(id, message, api));
    const tracked = current.finally(() => {
      if (this.queues.get(id) === tracked) this.queues.delete(id);
    });
    this.queues.set(id, tracked);
    return current;
  }
  /** Cancel active work for one DingTalk conversation. */
  cancel(message) {
    const id = sessionIdFor(this.config.accountId || this.config.clientId, message);
    const agent = this.handles.get(id)?.agent ?? this.ctx.agents.get(SessionId(id));
    if (agent === void 0 || agent.status === "idle") return false;
    agent.cancel({ kind: "user" });
    return true;
  }
  /** Dispose all bridge-owned agents after queued work settles. */
  async dispose() {
    await Promise.allSettled(this.queues.values());
    await Promise.allSettled([...this.handles.values()].map((handle) => handle.dispose()));
    this.handles.clear();
  }
  async processNow(id, message, api) {
    const handle = await this.getOrCreate(id);
    const agent = handle.agent;
    const start = agent.session.events.length;
    const content = await inboundContent(this.ctx, this.config, api, message, await this.includeImages(agent));
    agent.followup(createUserMessage({ content, source: { kind: "user" } }));
    await withTimeout(agent.whenIdle(), this.config.responseTimeoutMs, "DeepSeek Harness response");
    return this.collectReply(agent.session.events.slice(start));
  }
  async includeImages(agent) {
    if (this.config.imageInputMode === "always") return true;
    if (this.config.imageInputMode === "never") return false;
    const { provider, model } = agent.options;
    if (provider === void 0 || model === void 0) return false;
    const info = await this.ctx.llm.resolveModelInfo(provider, model);
    return info.inputModalities?.includes("image") ?? false;
  }
  async getOrCreate(id) {
    const existing = this.handles.get(id);
    if (existing !== void 0) return existing;
    const pending = this.creations.get(id);
    if (pending !== void 0) return pending;
    const creation = this.createOrResume(id).finally(() => this.creations.delete(id));
    this.creations.set(id, creation);
    const handle = await creation;
    this.handles.set(id, handle);
    return handle;
  }
  async createOrResume(id) {
    const sessionId = SessionId(id);
    const current = this.ctx.agentDefaultModel.currentSelection();
    const agentOptions = { provider: current.provider, model: current.model };
    if (this.persistedIds.has(id)) return this.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions });
    const handle = await this.ctx.agents.create({ sessionId, meta: { cwd: this.config.cwd }, agentOptions });
    this.persistedIds.add(id);
    handle.agent.inject(createUserMessage({
      content: [{ type: "text", text: this.config.systemPrompt }],
      source: { kind: "plugin", plugin: "deepseek-harness-dingtalk", form: "instructions" }
    }));
    return handle;
  }
  async collectReply(events) {
    const texts = [];
    const images = [];
    for (const event of events) {
      if (event.type !== "assistant/message") continue;
      for (const block of event.data.message.content) {
        if (block.type === "text" && block.text.trim()) texts.push(block.text.trim());
        if (block.type === "image") {
          const stored = await this.ctx.attachments.readImage(block.attachment);
          images.push({
            data: stored.data,
            mediaType: stored.ref.mediaType,
            ...stored.ref.name === void 0 ? {} : { name: stored.ref.name }
          });
        }
      }
    }
    const finalTurn = [...events].reverse().find((event) => event.type === "turn/end");
    if (texts.length === 0 && finalTurn?.type === "turn/end" && finalTurn.data.reason.kind === "error") {
      return { text: `\u5904\u7406\u5931\u8D25\uFF08${finalTurn.data.reason.error.code}\uFF09\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002`, images };
    }
    if (texts.length === 0 && images.length === 0) return { text: "\u5904\u7406\u5B8C\u6210\uFF0C\u4F46\u6CA1\u6709\u751F\u6210\u53EF\u53D1\u9001\u7684\u5185\u5BB9\u3002", images };
    return { text: texts.join("\n\n"), images };
  }
};

// src/stream.ts
import { DWClient, TOPIC_ROBOT } from "dingtalk-stream";

// src/types.ts
function parseDingTalkMessage(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("DingTalk Stream callback data is not valid JSON");
  }
  if (!isRecord2(parsed)) throw new Error("DingTalk Stream callback data must be an object");
  const msgId = requiredString(parsed, "msgId");
  const conversationId = requiredString(parsed, "conversationId");
  const conversationType = requiredString(parsed, "conversationType");
  const sessionWebhook = requiredHttpsUrl2(parsed, "sessionWebhook");
  const msgtype = typeof parsed.msgtype === "string" && parsed.msgtype.trim() ? parsed.msgtype.trim() : "text";
  return {
    ...parsed,
    msgId,
    msgtype,
    conversationId,
    conversationType,
    sessionWebhook
  };
}
function requiredString(value, key) {
  const field = value[key];
  if (typeof field !== "string" || !field.trim()) throw new Error(`DingTalk message ${key} is missing`);
  return field.trim();
}
function requiredHttpsUrl2(value, key) {
  const field = requiredString(value, key);
  const url = new URL(field);
  if (url.protocol !== "https:") throw new Error(`DingTalk message ${key} must use HTTPS`);
  return url.toString();
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// src/stream.ts
var DingTalkStreamClient = class {
  client;
  handler;
  stopped = false;
  handshakeTimeoutMs;
  constructor(clientId, clientSecret, config) {
    this.handshakeTimeoutMs = config.handshakeTimeoutMs;
    this.client = new DWClient({
      clientId,
      clientSecret,
      debug: config.debug,
      keepAlive: true,
      autoReconnect: true
    });
  }
  /** Register the robot topic before authenticating and opening the socket. */
  async connect(handler) {
    this.handler = handler;
    this.client.registerCallbackListener(TOPIC_ROBOT, (callback) => this.onCallback(callback));
    await this.client.connect();
    await this.waitForConnected();
  }
  /** Stop automatic reconnection and close the Stream socket. */
  async disconnect() {
    if (this.stopped) return;
    this.stopped = true;
    this.client.disconnect();
  }
  onCallback(callback) {
    const messageId = callback.headers?.messageId;
    if (messageId) this.client.socketCallBackResponse(messageId, { success: true });
    if (this.stopped || this.handler === void 0) return;
    let message;
    try {
      message = parseDingTalkMessage(callback.data);
    } catch {
      return;
    }
    void this.handler(message);
  }
  async waitForConnected() {
    const deadline = Date.now() + this.handshakeTimeoutMs;
    while (!this.client.connected && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!this.client.connected) {
      this.client.disconnect();
      throw new Error(`DingTalk Stream handshake timed out after ${this.handshakeTimeoutMs}ms`);
    }
  }
};

// src/bridge.ts
var OUTBOUND_TEST_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAYAAADDhn8LAAAACXBIWXMAAAPoAAAD6AG1e1JrAAACn0lEQVR4nO3XsZFCQRDEUDIhxA28g1gS4JwrCmQ8QwmoR/vh8Ty74MAN7K2DBzHicAP704FABCKQIxBH4CG4/3HgC+JwPB5HII7AQ3B9QRyBh+B81oGfWKIS1RGII/AQXF8QR+AhOH5iOQIPwf2WA/9BHJsH5wjEEXgIri+II/AQHD+xHIGH4PoP4gg8BOf3DvxJD4yAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwApZ1IJDACFjWgUACI2BZBwIJjIBlHQgkMAKWdSCQwAhY1oFAAiNgWQcCCYyAZR0IJDAClnUgkMAIWNaBQAIjYFkHAgmMgGUdCCQwAroOBBIYAcs6EEhgBCzrQCCBEbCsA4EERsCyDgQSGAHLOhBIYAQs60AggRGwrAOBBEbAsg4EEhgByzoQSGAELOtAIIERsKwDgQRGwLIOBBIYAcs6EEhgBCzrQCCBEbCsA4EERsCyDgQSGAHLOhBIYAQs60AggRGwrAOBBEbAsg4EEhgBCzr4AVwXepBk5abggAAAAABJRU5ErkJggg==",
  "base64"
);
var DingTalkHarnessBridge = class {
  constructor(ctx, config, streamFactory = (clientId, secret, resolved) => new DingTalkStreamClient(clientId, secret, resolved), apiFactory = (clientId, secret, resolved) => new DingTalkApiClient(clientId, secret, resolved)) {
    this.ctx = ctx;
    this.config = config;
    this.streamFactory = streamFactory;
    this.apiFactory = apiFactory;
    if (!isAbsolute(config.cwd)) throw new Error(`dingtalk-channel: cwd must be absolute, got ${JSON.stringify(config.cwd)}`);
    this.log = ctx.logger("deepseek-harness-dingtalk");
    this.seen = new SeenMessageIds(config.maxSeenMessageIds);
  }
  ctx;
  config;
  streamFactory;
  apiFactory;
  log;
  seen;
  inFlight = /* @__PURE__ */ new Set();
  stream;
  api;
  conversations;
  stopping = false;
  /** Resolve the managed secret, authenticate, and open DingTalk Stream. */
  async start() {
    const secret = await this.resolveSecret();
    const api = this.apiFactory(this.config.clientId, secret, this.config);
    const stream = this.streamFactory(this.config.clientId, secret, this.config);
    const conversations = new ConversationManager(this.ctx, this.config);
    this.api = api;
    this.stream = stream;
    this.conversations = conversations;
    await conversations.initialize();
    await stream.connect((message) => this.trackMessage(message));
    this.log.info("DingTalk Stream connected for client %s", shortId2(this.config.clientId));
  }
  /** Stop event intake, settle owned messages, and close the Stream socket. */
  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    if (this.stream !== void 0) await this.stream.disconnect();
    await Promise.allSettled(this.inFlight);
    if (this.conversations !== void 0) await this.conversations.dispose();
  }
  async trackMessage(message) {
    if (this.stopping || this.seen.hasOrAdd(message.msgId)) return;
    while (this.inFlight.size >= this.config.maxInFlightMessages && !this.stopping) await Promise.race(this.inFlight);
    if (this.stopping) return;
    const task = this.handleMessage(message).catch((error) => {
      this.log.error("DingTalk message %s failed: %s", shortId2(message.msgId), String(error));
    });
    const tracked = task.finally(() => this.inFlight.delete(tracked));
    this.inFlight.add(tracked);
    return tracked;
  }
  async handleMessage(message) {
    if (!this.allowed(message)) return;
    const command = extractMessage(message).text.trim().split(/\s+/, 1)[0]?.toLowerCase();
    if (command === "/bot-ping") {
      await this.sendReply(message, { text: "pong \u2014 DeepSeek Harness \u9489\u9489\u673A\u5668\u4EBA\u5DF2\u8FDE\u63A5\u3002", images: [] });
      return;
    }
    if (command === "/bot-help") {
      await this.sendReply(message, {
        text: [
          "DeepSeek Harness \u9489\u9489\u673A\u5668\u4EBA",
          "/bot-ping \u2014 \u68C0\u67E5\u8FDE\u901A\u6027",
          "/bot-image-test \u2014 \u53D1\u9001\u84DD\u8272\u56FE\u7247\uFF0C\u68C0\u67E5\u56FE\u7247\u94FE\u8DEF",
          "/bot-status \u2014 \u67E5\u770B\u5F53\u524D\u8FDE\u63A5\u72B6\u6001",
          "/bot-cancel \u2014 \u53D6\u6D88\u5F53\u524D\u751F\u6210",
          "\u5176\u4ED6\u6D88\u606F\u4F1A\u4EA4\u7ED9\u5F53\u524D Harness \u9ED8\u8BA4\u6A21\u578B\u5904\u7406\u3002"
        ].join("\n"),
        images: []
      });
      return;
    }
    if (command === "/bot-image-test") {
      await this.sendReply(message, {
        text: "\u84DD\u8272\u6D4B\u8BD5\u56FE\u7247\u53D1\u9001\u6210\u529F\u3002",
        images: [{ data: OUTBOUND_TEST_PNG, mediaType: "image/png", name: "dingtalk-image-test.png" }]
      });
      return;
    }
    if (command === "/bot-status") {
      await this.sendReply(message, {
        text: "\u9489\u9489 Stream \u957F\u8FDE\u63A5\u6B63\u5E38\uFF0CDeepSeek Harness \u4F1A\u8BDD\u6309\u804A\u5929\u72EC\u7ACB\u6301\u4E45\u5316\u3002",
        images: []
      });
      return;
    }
    if (command === "/bot-cancel") {
      const cancelled = this.requireConversations().cancel(message);
      await this.sendReply(message, { text: cancelled ? "\u5DF2\u8BF7\u6C42\u53D6\u6D88\u5F53\u524D\u751F\u6210\u3002" : "\u5F53\u524D\u6CA1\u6709\u6B63\u5728\u751F\u6210\u7684\u56DE\u590D\u3002", images: [] });
      return;
    }
    try {
      const reply = await this.requireConversations().process(message, this.requireApi());
      await this.sendReply(message, reply);
    } catch (error) {
      this.log.error("DingTalk message processing failed: %s", String(error));
      await this.sendReply(message, { text: "\u5904\u7406\u6D88\u606F\u65F6\u53D1\u751F\u9519\u8BEF\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002", images: [] });
    }
  }
  allowed(message) {
    if (message.conversationType === "1") {
      const sender = message.senderStaffId || message.senderId || "";
      return this.config.singlePolicy === "open" || this.config.singlePolicy === "allowlist" && this.config.singleAllowFrom.includes(sender);
    }
    if (this.config.groupPolicy === "disabled") return false;
    return this.config.groupPolicy === "open" || this.config.groupAllowChats.includes(message.conversationId);
  }
  async sendReply(message, reply) {
    const api = this.requireApi();
    const text = truncateText(reply.text, this.config.maxReplyChars);
    if (text) await api.sendText(message.sessionWebhook, text);
    for (const image of reply.images.slice(0, this.config.maxReplyImages)) {
      await api.sendImage(message.sessionWebhook, image.data, image.name);
    }
  }
  async resolveSecret() {
    const resolved = await this.ctx.credentials.resolve(credentialRef(this.config.clientSecretRef));
    const secret = resolved?.value.trim();
    if (!secret) throw new Error(`dingtalk-channel: credential ${JSON.stringify(this.config.clientSecretRef)} is not configured`);
    return secret;
  }
  requireApi() {
    if (this.api === void 0) throw new Error("DingTalk API has not started");
    return this.api;
  }
  requireConversations() {
    if (this.conversations === void 0) throw new Error("DingTalk conversations have not started");
    return this.conversations;
  }
};
function shortId2(value) {
  return value.length <= 8 ? value : value.slice(0, 8);
}

// src/config.ts
import z from "@deepseek-ai/schemastery";
var Config = z.object({
  clientId: z.string().required(),
  clientSecretRef: z.string().default("DINGTALK_CLIENT_SECRET"),
  accountId: z.string().default(""),
  cwd: z.string().required(),
  debug: z.boolean().default(false),
  singlePolicy: z.union(["open", "allowlist", "disabled"]).default("open"),
  singleAllowFrom: z.array(z.string()).default([]),
  groupPolicy: z.union(["open", "allowlist", "disabled"]).default("open"),
  groupAllowChats: z.array(z.string()).default([]),
  imageInputMode: z.union(["auto", "always", "never"]).default("auto"),
  responseTimeoutMs: z.number().step(1).min(1).default(3e5),
  apiTimeoutMs: z.number().step(1).min(1).default(15e3),
  mediaDownloadTimeoutMs: z.number().step(1).min(1).default(3e4),
  sendTimeoutMs: z.number().step(1).min(1).default(3e4),
  handshakeTimeoutMs: z.number().step(1).min(1).default(15e3),
  sendRetries: z.number().step(1).min(0).max(5).default(2),
  maxReplyChars: z.number().step(1).min(100).max(3e4).default(2e4),
  maxReplyImages: z.number().step(1).min(0).max(9).default(4),
  maxOutboundImageBytes: z.number().step(1).min(1024).max(20 * 1024 * 1024).default(10 * 1024 * 1024),
  maxInFlightMessages: z.number().step(1).min(1).max(100).default(8),
  maxSeenMessageIds: z.number().step(1).min(100).max(1e5).default(5e3),
  systemPrompt: z.string().default(
    "You are replying through DingTalk. Keep replies clear and suitable for chat. Do not reveal credentials, session webhooks, or internal system data. When a request needs an interactive approval that DingTalk cannot provide, explain what approval is needed instead of waiting indefinitely."
  )
});

// src/index.ts
var name = "deepseek-harness-dingtalk";
var inject = ["agentDefaultModel", "agents", "attachments", "credentials", "llm", "sessionPersistence"];
async function apply(ctx, config) {
  const bridge = new DingTalkHarnessBridge(ctx, config);
  await ctx.effect(async function* () {
    yield async () => bridge.stop();
    await bridge.start();
  }, "deepseek-harness-dingtalk.stream");
}
var index_default = { name, inject, Config, apply };
export {
  Config,
  DingTalkApiClient,
  DingTalkHarnessBridge,
  DingTalkStreamClient,
  SeenMessageIds,
  apply,
  index_default as default,
  detectImageMediaType,
  extractMessage,
  inboundContent,
  inject,
  name,
  parseDingTalkMessage,
  sessionIdFor,
  truncateText,
  withTimeout
};
//# sourceMappingURL=index.js.map