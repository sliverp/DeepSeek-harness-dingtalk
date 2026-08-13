# DeepSeek Harness 钉钉插件

基于钉钉官方 `dingtalk-stream` SDK 的 DeepSeek Harness 长连接通道。无需公网 IP 或回调服务器，使用 Client ID 和 Client Secret 即可连接应用机器人。

## 功能

- 官方 Stream WebSocket 长连接、心跳和自动重连
- 单聊和群聊访问策略与白名单
- 普通文字、Markdown、富文本、语音转写和图片输入
- 通过官方 `downloadCode` API 下载图片并保存为 Harness 附件
- 根据模型能力启用图片多模态输入，文本模型得到附件说明
- 模型文字回复和生成图片上传发送
- 每个钉钉会话独立、可恢复的 Harness 会话
- `/bot-ping`、`/bot-help`、`/bot-image-test`、`/bot-status`、`/bot-cancel`
- Client Secret 通过 Harness 凭据服务解析

## 安装

```sh
pnpm dsh plugin --profile web add https://github.com/sliverp/DeepSeek-harness-dingtalk/releases/download/v0.1.0/deepseek-harness-dingtalk-0.1.0.tgz
```

本地开发版本：

```sh
pnpm dsh plugin --profile web add /absolute/path/to/DeepSeek-harness-dingtalk
```

## 钉钉开放平台配置

1. 打开[钉钉开放平台](https://open-dev.dingtalk.com/)，进入「应用开发」。
2. 创建企业内部应用并添加机器人能力；也可以使用官方「一键创建 OpenClaw 机器人应用」。
3. 在「凭证与基础信息」复制 Client ID（原 AppKey）和 Client Secret（原 AppSecret）。
4. 把 Client ID 写入 `DINGTALK_CLIENT_ID`，把 Client Secret 保存为 Harness 凭据 `DINGTALK_CLIENT_SECRET`。

开发时可从环境变量注入：

```sh
export DINGTALK_CLIENT_ID='ding_your-client-id'
export DINGTALK_CLIENT_SECRET='your-client-secret'
pnpm dsh --profile web
```

长期运行时，建议把 Client ID 放在 `~/.dsh/.env`，并通过 Harness 凭据设置界面保存 Client Secret。不要把真实凭据提交到 Git。

## 配置

安装包默认添加：

```yaml
- id: dingtalk-channel
  name: deepseek-harness-dingtalk
  config:
    clientId: !!js process.env.DINGTALK_CLIENT_ID
    clientSecretRef: DINGTALK_CLIENT_SECRET
    cwd: !!js process.env.DSH_DINGTALK_CWD ?? process.cwd()
```

生产环境建议改为白名单：

```yaml
    singlePolicy: allowlist
    singleAllowFrom: [staff-id-1]
    groupPolicy: allowlist
    groupAllowChats: [conversation-id-1]
    imageInputMode: auto
```

访问策略可选 `open`、`allowlist`、`disabled`。机器人收到第一条消息后，可从钉钉回调中的发送者和会话标识配置白名单。

## 验证

启动后向机器人发送：

```text
/bot-ping
/bot-image-test
```

前者应返回 `pong`，后者应返回文字和蓝色图片。再发送普通文字和一张图片，以验证模型和入站附件链路。

## 安全说明

- Stream 回调会立即确认，避免钉钉重复投递；业务消息 ID 也会去重。
- `sessionWebhook` 只用于当前消息回复，不记录、不持久化、不发送给模型。
- 媒体下载和上传均使用钉钉官方 API，发送图片有大小限制。
- 生产环境应配合 Harness 最小工具权限和工作目录限制。

## 开发

```sh
pnpm install
pnpm run check
pnpm pack
```

协议、消息格式和媒体流程参考钉钉官方 [DingTalk-Real-AI/dingtalk-openclaw-connector](https://github.com/DingTalk-Real-AI/dingtalk-openclaw-connector) `v0.8.24`。本项目使用 MIT 许可证。
