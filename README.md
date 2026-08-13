# DeepSeek Harness DingTalk plugin

A DeepSeek Harness channel powered by the official `dingtalk-stream` SDK. It uses Stream WebSocket delivery, so no public callback server is required; a Client ID and Client Secret are sufficient for an application robot.

## Features

- Official Stream WebSocket, heartbeat, and automatic reconnection
- Direct and group policies with allowlists
- Text, Markdown, rich-text, voice transcription, and image input
- Official `downloadCode` image retrieval into durable Harness attachments
- Model-aware multimodal input with text-only fallback metadata
- Model text replies and generated-image upload
- Persistent, isolated Harness sessions per DingTalk conversation
- `/bot-ping`, `/bot-help`, `/bot-image-test`, `/bot-status`, `/bot-cancel`
- Client Secret resolution through the Harness credential service

## Install

```sh
pnpm dsh plugin --profile web add https://github.com/sliverp/DeepSeek-harness-dingtalk/releases/download/v0.1.0/deepseek-harness-dingtalk-0.1.0.tgz
```

For a local checkout:

```sh
pnpm dsh plugin --profile web add /absolute/path/to/DeepSeek-harness-dingtalk
```

## Configure DingTalk

1. Open the [DingTalk developer console](https://open-dev.dingtalk.com/) and create an internal application.
2. Add the robot capability, or use DingTalk's official one-click OpenClaw robot application flow.
3. Copy the Client ID (formerly AppKey) and Client Secret (formerly AppSecret) from the credentials page.
4. Put the Client ID in `DINGTALK_CLIENT_ID` and store the Client Secret under the Harness credential reference `DINGTALK_CLIENT_SECRET`.

Environment injection is supported for development:

```sh
export DINGTALK_CLIENT_ID='ding_your-client-id'
export DINGTALK_CLIENT_SECRET='your-client-secret'
pnpm dsh --profile web
```

For durable use, put the Client ID in `~/.dsh/.env` and store the Client Secret through the Harness credential settings surface. Never commit credentials.

## Bundle configuration

```yaml
- id: dingtalk-channel
  name: deepseek-harness-dingtalk
  config:
    clientId: !!js process.env.DINGTALK_CLIENT_ID
    clientSecretRef: DINGTALK_CLIENT_SECRET
    cwd: !!js process.env.DSH_DINGTALK_CWD ?? process.cwd()
```

Restrictive production example:

```yaml
    singlePolicy: allowlist
    singleAllowFrom: [staff-id-1]
    groupPolicy: allowlist
    groupAllowChats: [conversation-id-1]
    imageInputMode: auto
```

Policies accept `open`, `allowlist`, or `disabled`. Combine allowlists with least-privilege Harness tool and workspace permissions.

## Verify

Send `/bot-ping` and `/bot-image-test`. The bot should return `pong`, followed by a blue diagnostic image. Send ordinary text and an image to verify the model and inbound attachment path.

## Security

- Stream callbacks are acknowledged immediately and business message IDs are deduplicated.
- A `sessionWebhook` is used only for its originating reply; it is not logged, persisted, or exposed to the model.
- Media transfer uses official DingTalk APIs and enforces an outbound size limit.

## Develop

```sh
pnpm install
pnpm run check
pnpm pack
```

Protocol, message, and media behavior were cross-checked against DingTalk's official [DingTalk-Real-AI/dingtalk-openclaw-connector](https://github.com/DingTalk-Real-AI/dingtalk-openclaw-connector) `v0.8.24`. MIT licensed.
