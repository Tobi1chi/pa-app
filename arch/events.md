# 事件目录

<!-- 由 pa-app 的 node scripts/arch/build.mjs 从代码生成，请勿手改。 -->

插件把事件发到消息总线（pa-agentmsg），总线按订阅唤醒常驻助理。

| 事件 | 发布方 | 唤醒 | 阶段 |
|---|---|---|---|
| `digest.morning` | pa-shell | 主 PA（订阅 `digest.morning`） | 底座 → 交互 |
| `dream.done` | pa-shell，代夜间整理发布 | 没有助理订阅 | 整理 |
| `dream.failed` | pa-shell，代夜间整理发布 | 没有助理订阅 | 整理 |
| `dream.followups` | pa-shell，代夜间整理发布 | 注意力中枢（订阅 `dream.followups`） | 整理 → 注意力 |
| `mail.account` | pa-mail | 注意力中枢（订阅 `mail.*`） | 感知 → 注意力 |
| `mail.new` | pa-mail | 注意力中枢（订阅 `mail.*`） | 感知 → 注意力 |
| `sense.*` | pa-sense | 注意力中枢（订阅 `sense.*`） | 感知 → 注意力 |
| `voice.ended` | pa-voice | 没有助理订阅 | 交互 |
| `voice.undelivered` | pa-voice | 没有助理订阅 | 交互 |

## 不走事件的消息

- 用户的话：pa-imgateway 调用总线，直接进主 PA 的收件箱。
- 注意力中枢 → 主 PA：用 send 转交要告诉用户的事
- 主 PA → 子助理：用 `browser`、`coding`、`send_message` 委派任务
